/**
 * 纯前端 Web Audio API 敲字打碟引擎 (Vinyl Typewriter)
 *
 * 音频链路：
 * Voice Nodes -> voiceBus (GainNode) -> warmthFilter (Low-Pass)
 *   -> limiter (DynamicsCompressorNode) -> masterGain (静音/主音量平滑控制)
 *   -> destination
 */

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
  /** 横向归一化位置 (0 ~ 1)，便于后续扩展光晕与声像 */
  normalizedX: number;
  frequency?: number;
}

interface LetterKeyLayout {
  /** 0 ~ 9 对应跨两八度五声音阶（左低右高） */
  noteIndex: number;
  /** 横向物理位置 (0 ~ 1) */
  x: number;
  /** 行亮度系数：上排略亮，下排更柔和 */
  brightness: number;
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
  private masterGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  private muted = false;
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

    // 1. 汇流总线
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

    // 4. 主音量与静音控制节点
    const masterGain = ctx.createGain();
    masterGain.gain.value = this.muted ? 0 : this.masterVolume;

    voiceBus.connect(warmthFilter);
    warmthFilter.connect(limiter);
    limiter.connect(masterGain);
    masterGain.connect(ctx.destination);

    this.ctx = ctx;
    this.voiceBus = voiceBus;
    this.masterGain = masterGain;
    this.noiseBuffer = this.createNoiseBuffer(ctx, 1.0);

    return ctx;
  }

  /**
   * 预生成 1 秒柔和粉红/白噪混合缓冲区，供黑胶搓盘声与轻沙锤复用
   */
  private createNoiseBuffer(ctx: AudioContext, durationSec: number): AudioBuffer {
    const sampleCount = Math.floor(ctx.sampleRate * durationSec);
    const buffer = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
    const data = buffer.getChannelData(0);

    // 轻度一阶低通平滑，比生硬白噪更像胶片/黑胶自然质感
    let last = 0;
    for (let i = 0; i < sampleCount; i++) {
      const white = Math.random() * 2 - 1;
      last = last * 0.35 + white * 0.65;
      data[i] = last;
    }
    return buffer;
  }

  /**
   * 在首次用户交互时解锁并恢复 AudioContext
   */
  public unlock(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    if (ctx.state === "suspended") {
      void ctx.resume().catch(() => {
        // 浏览器策略阻止时静默忽略，等待下一次交互恢复
      });
    }
  }

  /**
   * 联动页面顶部音量开关（使用指数平滑过渡，切换无爆音）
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
    this.masterGain.gain.setTargetAtTime(targetGain, now, 0.015);
  }

  public isMuted(): boolean {
    return this.muted;
  }

  /**
   * 统一的键盘事件发声入口
   * 优先使用物理键位 e.code，兼容 macOS 中文拼音输入法（e.key === "Process"）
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
      this.playElectricPianoNote(freq, letterLayout.x, letterLayout.brightness);
      return {
        type: "note",
        normalizedX: letterLayout.x,
        frequency: freq,
      };
    }

    // 2. Space -> 柔和低频底鼓
    if (code === "Space" || key === " ") {
      this.playSoftKick();
      return { type: "kick", normalizedX: 0.5 };
    }

    // 3. Backspace -> 轻柔黑胶倒转搓盘声
    if (code === "Backspace" || key === "Backspace") {
      this.playVinylScratch();
      return { type: "scratch", normalizedX: 0.88 };
    }

    // 4. Enter -> 温暖泛音
    if (code === "Enter" || code === "NumpadEnter" || key === "Enter") {
      this.playHarmonicChime();
      return { type: "chime", normalizedX: 0.84 };
    }

    // 5. 数字与标点 -> 轻沙锤
    const isShaker =
      SHAKER_CODES.has(code) ||
      (key.length === 1 &&
        /^[0-9\p{P}\p{S}]$/u.test(key));

    if (isShaker) {
      const normalizedX = this.estimateShakerX(code);
      this.playSoftShaker(normalizedX);
      return { type: "shaker", normalizedX };
    }

    return null;
  }

  private estimateShakerX(code: string): number {
    if (code.startsWith("Digit")) {
      const digit = Number(code.slice(5));
      if (!Number.isNaN(digit)) {
        return digit === 0 ? 0.92 : Math.min(0.95, Math.max(0.08, digit * 0.095));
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
      // 控制在 -0.32 ~ +0.32 之间，既有空间宽度又不会偏耳
      panner.pan.value = (normalizedX - 0.5) * 0.64;
      node.connect(panner);
      panner.connect(this.voiceBus);
      return panner;
    }

    node.connect(this.voiceBus);
    return null;
  }

  /**
   * A-Z：温暖柔和的 Lo-Fi 电钢琴（正弦波 + 轻微失谐三角波 + 柔和低通包络）
   */
  private playElectricPianoNote(
    freq: number,
    normalizedX: number,
    brightness: number
  ): void {
    this.unlock();
    if (this.muted || !this.ctx || !this.voiceBus) return;

    const ctx = this.ctx;
    const now = ctx.currentTime;

    // 轻微力度随机化，让连打听感自然灵动
    const humanize = 0.92 + Math.random() * 0.16;
    const peakGain = 0.21 * humanize;
    // 低音略长，高音略收紧
    const decayTime = 0.72 - normalizedX * 0.18;

    // 1. 正弦波主音（温暖浑厚基频）
    const sineOsc = ctx.createOscillator();
    sineOsc.type = "sine";
    sineOsc.frequency.setValueAtTime(freq, now);

    const sineGain = ctx.createGain();
    sineGain.gain.setValueAtTime(0.72, now);

    // 2. 三角波谐波层（微失谐 +2.5 cents 营造复古电钢温暖厚度）
    const triOsc = ctx.createOscillator();
    triOsc.type = "triangle";
    triOsc.frequency.setValueAtTime(freq, now);
    triOsc.detune.setValueAtTime(2.5, now);

    const triGain = ctx.createGain();
    triGain.gain.setValueAtTime(0.24, now);

    // 3. 极轻二次泛音（模拟电钢音叉击弦瞬态，快速衰减，绝不尖锐）
    const tineOsc = ctx.createOscillator();
    tineOsc.type = "sine";
    tineOsc.frequency.setValueAtTime(freq * 2, now);

    const tineGain = ctx.createGain();
    tineGain.gain.setValueAtTime(0.0001, now);
    tineGain.gain.linearRampToValueAtTime(0.075, now + 0.006);
    tineGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.09);

    // 4. 低通滤波器（带包络下滑，做出 Rhodes 般的丝滑暖感）
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.Q.setValueAtTime(0.85, now);
    const startCutoff = Math.min(2400, Math.max(720, freq * 3.2 * brightness));
    const endCutoff = Math.max(380, freq * 1.45);
    filter.frequency.setValueAtTime(startCutoff, now);
    filter.frequency.exponentialRampToValueAtTime(endCutoff, now + 0.28);

    // 5. 平滑振幅包络（柔和起音防咔哒声，指数自然衰减）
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
   * Space：柔和低频 Lo-Fi 底鼓（正弦频扫 + 240Hz 低通滤除硬敲击）
   */
  private playSoftKick(): void {
    this.unlock();
    if (this.muted || !this.ctx || !this.voiceBus) return;

    const ctx = this.ctx;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(124, now);
    osc.frequency.exponentialRampToValueAtTime(46, now + 0.095);

    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(240, now);
    filter.Q.setValueAtTime(0.7, now);

    const envGain = ctx.createGain();
    envGain.gain.setValueAtTime(0.0001, now);
    envGain.gain.linearRampToValueAtTime(0.38, now + 0.006);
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

    // 1. 滤波扫频摩擦层（模拟唱针倒滑黑胶沟槽）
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

    // 2. 极轻倒转音高上滑层（增加“搓盘”辨识度但克制不刺耳）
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
    filter.frequency.setValueAtTime(2600, now);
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
    // 轻微随机中心频率，让连续打数字/标点更有真实沙锤律动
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
