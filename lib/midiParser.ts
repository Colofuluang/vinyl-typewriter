/**
 * 纯前端零依赖标准 MIDI（SMF Type 0 / Type 1）本地解析器
 *
 * 特性与护栏：
 * - 严格在浏览器本地通过 ArrayBuffer 解析，不向服务端上传任何文件
 * - 校验扩展名（.mid / .midi）、体积（<= 1 MB）与 MThd 魔数，拦截非法 division（<= 0 或 SMPTE）
 * - 完整支持 Running Status（运行状态字节），仅采集 Note On (0x9n) 且 velocity > 0 的事件
 * - VLQ 读取硬限最多 4 字节，所有 DataView / MTrk 偏移做严格越界检查防死循环
 * - 自动过滤鼓组通道（Channel 10，索引 9），以首组有效音符归零去除前导长静音
 * - 同步音符（<= 0.06 拍）自动折叠为主旋律（48~84）+ 最多 3 音左手和弦（36~67），上限 240 音
 */

import type { PianoSong, PianoSongNote } from "@/lib/pianoSongs";

export const MIDI_MAX_FILE_BYTES = 1024 * 1024; // 1 MB
export const MIDI_MIN_NOTES = 4;
export const MIDI_MAX_NOTES = 240;

const DEFAULT_BPM = 90;
const MIN_BPM = 55;
const MAX_BPM = 140;

const SYNC_TOLERANCE_BEATS = 0.06;
const MIN_NOTE_BEATS = 0.25;
const MAX_NOTE_BEATS = 4;
const FINAL_NOTE_BEATS = 1.5;

const LEAD_MIN_MIDI = 48;
const LEAD_MAX_MIDI = 84;
const HARMONY_MIN_MIDI = 36;
const HARMONY_MAX_MIDI = 67;
const MAX_HARMONY_NOTES = 3;

const MAX_TITLE_CHARS = 18;
const FALLBACK_TITLE = "本地 MIDI 乐谱";

export type MidiParseResult =
  | {
      ok: true;
      song: PianoSong;
      rawGroupCount: number;
      truncated: boolean;
    }
  | {
      ok: false;
      error: string;
    };

interface RawMidiNote {
  tick: number;
  beat: number;
  midi: number;
}

interface TempoEvent {
  tick: number;
  usPerQuarter: number;
}

interface NoteGroup {
  startBeat: number;
  midis: number[];
}

function readAscii4(view: DataView, offset: number): string {
  return String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3)
  );
}

/**
 * 读取标准 MIDI VLQ（Variable-Length Quantity），硬限最多 4 字节并严格检查边界
 */
function readVlq(
  view: DataView,
  startOffset: number,
  limit: number
): { value: number; nextOffset: number } | null {
  let value = 0;
  let offset = startOffset;

  for (let i = 0; i < 4; i++) {
    if (offset >= limit) {
      return null;
    }
    const byte = view.getUint8(offset);
    offset += 1;
    value = (value << 7) | (byte & 0x7f);

    if ((byte & 0x80) === 0) {
      return { value, nextOffset: offset };
    }
  }

  // 超过 4 字节视为畸形 VLQ，直接拦截防死循环或溢出
  return null;
}

function shiftOctaveToRange(midi: number, min: number, max: number): number {
  let value = Math.round(midi);
  while (value < min) value += 12;
  while (value > max) value -= 12;
  return Math.min(max, Math.max(min, value));
}

function clampBeats(rawBeats: number): number {
  const clamped = Math.min(MAX_NOTE_BEATS, Math.max(MIN_NOTE_BEATS, rawBeats));
  return Math.round(clamped * 100) / 100;
}

/**
 * 清洗文件名：去除 .mid/.midi 后缀、清除控制字符并截断至 <= 18 字
 */
export function sanitizeMidiTitle(fileName?: string): string {
  if (!fileName) return FALLBACK_TITLE;

  const withoutExt = fileName.replace(/\.(midi?|MID|MIDI)$/i, "");
  const cleaned = withoutExt
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, "")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned) return FALLBACK_TITLE;

  const chars = Array.from(cleaned);
  return chars.length > MAX_TITLE_CHARS
    ? chars.slice(0, MAX_TITLE_CHARS).join("")
    : cleaned;
}

/**
 * 文件级前置校验（扩展名与体积上限）
 */
export function validateMidiFileMeta(file: {
  name: string;
  size: number;
}): string | null {
  const name = file.name.trim();
  if (!/\.midi?$/i.test(name)) {
    return "仅支持导入 .mid 或 .midi 格式的标准 MIDI 乐谱文件。";
  }

  if (file.size <= 0) {
    return "该 MIDI 文件为空，请重新选择有效文件。";
  }

  if (file.size > MIDI_MAX_FILE_BYTES) {
    return "MIDI 文件体积不能超过 1 MB，请选择更轻量的乐谱文件。";
  }

  return null;
}

/**
 * 纯前端本地解析标准 SMF ArrayBuffer -> PianoSong
 */
export function parseMidiArrayBuffer(
  buffer: ArrayBuffer,
  fileName?: string
): MidiParseResult {
  const byteLength = buffer.byteLength;
  if (byteLength < 14) {
    return {
      ok: false,
      error: "文件过小或不是有效的 MIDI 文件，请检查后重试。",
    };
  }

  if (byteLength > MIDI_MAX_FILE_BYTES) {
    return {
      ok: false,
      error: "MIDI 文件体积不能超过 1 MB，请选择更轻量的乐谱文件。",
    };
  }

  const view = new DataView(buffer);

  // 1. 校验 MThd 魔数与文件头
  if (readAscii4(view, 0) !== "MThd") {
    return {
      ok: false,
      error: "文件头校验失败（非标准 MThd），请选择有效的 .mid 文件。",
    };
  }

  const headerLength = view.getUint32(4, false);
  if (headerLength < 6 || 8 + headerLength > byteLength) {
    return {
      ok: false,
      error: "MIDI 文件头结构异常或数据不完整，无法解析。",
    };
  }

  const format = view.getUint16(8, false);
  if (format !== 0 && format !== 1) {
    return {
      ok: false,
      error: "暂仅支持标准 SMF Type 0 / Type 1 格式的 MIDI 乐谱。",
    };
  }

  const numTracks = view.getUint16(10, false);
  if (numTracks <= 0) {
    return {
      ok: false,
      error: "该 MIDI 文件不包含任何音轨。",
    };
  }

  const division = view.getUint16(12, false);
  // 拦截非法 division（<= 0 或最高位为 1 的 SMPTE 时间码）
  if (division <= 0 || (division & 0x8000) !== 0) {
    return {
      ok: false,
      error: "该 MIDI 使用了不支持的 SMPTE 时间码或非法分度，请换用常规节拍 MIDI。",
    };
  }

  const ticksPerQuarter = division;
  const rawNotes: RawMidiNote[] = [];
  const tempoEvents: TempoEvent[] = [];

  // 2. 遍历所有 Chunk，解析 MTrk 音轨
  let offset = 8 + headerLength;
  let parsedTracks = 0;

  while (offset + 8 <= byteLength && parsedTracks < numTracks) {
    const chunkId = readAscii4(view, offset);
    const chunkLength = view.getUint32(offset + 4, false);
    const chunkDataStart = offset + 8;
    const chunkEnd = chunkDataStart + chunkLength;

    // 严格越界检查，防止畸形长度字段引发越界或死循环
    if (chunkEnd < chunkDataStart || chunkEnd > byteLength) {
      return {
        ok: false,
        error: "MIDI 音轨数据不完整或已损坏，无法解析。",
      };
    }

    if (chunkId !== "MTrk") {
      offset = chunkEnd;
      continue;
    }

    parsedTracks += 1;
    let pos = chunkDataStart;
    let absTick = 0;
    let runningStatus = 0;

    while (pos < chunkEnd) {
      const dt = readVlq(view, pos, chunkEnd);
      if (!dt) {
        return {
          ok: false,
          error: "MIDI 音轨时间戳编码异常，文件可能已损坏。",
        };
      }

      absTick += dt.value;
      pos = dt.nextOffset;

      if (pos >= chunkEnd) {
        return {
          ok: false,
          error: "MIDI 音轨事件截断，文件可能已损坏。",
        };
      }

      const peek = view.getUint8(pos);
      let status: number;

      if (peek >= 0x80) {
        status = peek;
        pos += 1;

        if (status < 0xf0) {
          // 通道语音消息更新 Running Status
          runningStatus = status;
        } else if (status === 0xf0 || status === 0xf7 || status === 0xff) {
          // SMF 规范：Meta 与 SysEx 事件清除 Running Status
          runningStatus = 0;
        }
      } else {
        // Running Status（运行状态字节复用）
        if (runningStatus < 0x80 || runningStatus >= 0xf0) {
          return {
            ok: false,
            error: "MIDI 运行状态字节缺失或异常，文件可能已损坏。",
          };
        }
        status = runningStatus;
      }

      if (status === 0xff) {
        // Meta Event: 0xFF <type> <len VLQ> <data>
        if (pos >= chunkEnd) {
          return {
            ok: false,
            error: "MIDI 元事件结构异常，无法解析。",
          };
        }
        const metaType = view.getUint8(pos);
        pos += 1;

        const metaLen = readVlq(view, pos, chunkEnd);
        if (!metaLen) {
          return {
            ok: false,
            error: "MIDI 元事件长度编码异常，无法解析。",
          };
        }
        pos = metaLen.nextOffset;

        if (pos + metaLen.value > chunkEnd) {
          return {
            ok: false,
            error: "MIDI 元事件数据越界，文件可能已损坏。",
          };
        }

        if (metaType === 0x51 && metaLen.value === 3) {
          // Set Tempo：微秒/四分音符
          const usPerQuarter =
            (view.getUint8(pos) << 16) |
            (view.getUint8(pos + 1) << 8) |
            view.getUint8(pos + 2);
          if (usPerQuarter > 0) {
            tempoEvents.push({ tick: absTick, usPerQuarter });
          }
        }

        pos += metaLen.value;

        if (metaType === 0x2f) {
          // End of Track
          break;
        }
        continue;
      }

      if (status === 0xf0 || status === 0xf7) {
        // SysEx Event
        const sysexLen = readVlq(view, pos, chunkEnd);
        if (!sysexLen) {
          return {
            ok: false,
            error: "MIDI 系统独占消息长度异常，无法解析。",
          };
        }
        pos = sysexLen.nextOffset;
        if (pos + sysexLen.value > chunkEnd) {
          return {
            ok: false,
            error: "MIDI 系统独占消息越界，文件可能已损坏。",
          };
        }
        pos += sysexLen.value;
        continue;
      }

      if (status >= 0xf1 && status <= 0xfe) {
        // 极少数 SMF 中可能出现的 System Common / Realtime 字节
        const extraBytes =
          status === 0xf2 ? 2 : status === 0xf1 || status === 0xf3 ? 1 : 0;
        if (pos + extraBytes > chunkEnd) {
          return {
            ok: false,
            error: "MIDI 系统事件数据越界，文件可能已损坏。",
          };
        }
        pos += extraBytes;
        continue;
      }

      const eventType = status & 0xf0;
      const channel = status & 0x0f;

      if (eventType === 0xc0 || eventType === 0xd0) {
        // Program Change / Channel Pressure：1 字节数据
        if (pos + 1 > chunkEnd) {
          return {
            ok: false,
            error: "MIDI 通道事件数据截断，文件可能已损坏。",
          };
        }
        pos += 1;
        continue;
      }

      if (
        eventType === 0x80 ||
        eventType === 0x90 ||
        eventType === 0xa0 ||
        eventType === 0xb0 ||
        eventType === 0xe0
      ) {
        // 其余通道语音事件：2 字节数据
        if (pos + 2 > chunkEnd) {
          return {
            ok: false,
            error: "MIDI 音符事件数据截断，文件可能已损坏。",
          };
        }
        const data1 = view.getUint8(pos);
        const data2 = view.getUint8(pos + 1);
        pos += 2;

        // 仅采集 Note On (0x9n) 且 velocity > 0 的事件（velocity === 0 视为 Note Off），跳过鼓组通道 10（索引 9）
        if (eventType === 0x90 && data2 > 0 && channel !== 9) {
          rawNotes.push({
            tick: absTick,
            beat: absTick / ticksPerQuarter,
            midi: data1 & 0x7f,
          });
        }
        continue;
      }

      return {
        ok: false,
        error: "检测到不支持的 MIDI 事件字节，无法解析。",
      };
    }

    offset = chunkEnd;
  }

  if (rawNotes.length === 0) {
    return {
      ok: false,
      error: "该 MIDI 文件中未检测到有效的旋律音符（已自动过滤鼓组轨）。",
    };
  }

  // 3. 解析首段有效 Tempo（默认 90 BPM，夹逼 55~140 BPM）
  let bpm = DEFAULT_BPM;
  if (tempoEvents.length > 0) {
    tempoEvents.sort((a, b) => a.tick - b.tick);
    const rawBpm = Math.round(60_000_000 / tempoEvents[0].usPerQuarter);
    bpm = Math.min(MAX_BPM, Math.max(MIN_BPM, rawBpm));
  }

  // 4. 排序、首组归零（去除前导长静音）并按 <= 0.06 拍合并同步发声音符
  rawNotes.sort((a, b) => a.beat - b.beat || b.midi - a.midi);
  const firstBeat = rawNotes[0].beat;

  const groups: NoteGroup[] = [];
  for (const item of rawNotes) {
    const normalizedBeat = item.beat - firstBeat;
    const lastGroup = groups[groups.length - 1];

    if (
      lastGroup &&
      normalizedBeat - lastGroup.startBeat <= SYNC_TOLERANCE_BEATS
    ) {
      lastGroup.midis.push(item.midi);
    } else {
      groups.push({
        startBeat: normalizedBeat,
        midis: [item.midi],
      });
    }
  }

  if (groups.length < MIDI_MIN_NOTES) {
    return {
      ok: false,
      error: `有效旋律音符不足 ${MIDI_MIN_NOTES} 个，无法生成完整星轨乐谱。`,
    };
  }

  const rawGroupCount = groups.length;
  const truncated = rawGroupCount > MIDI_MAX_NOTES;
  const selectedGroups = groups.slice(0, MIDI_MAX_NOTES);

  // 5. 多轨智能折叠：最高音为主旋律（48~84），其余较低音去重取最多 3 音作为左手和弦（36~67）
  const songNotes: PianoSongNote[] = selectedGroups.map((group, idx) => {
    const uniqueDesc = Array.from(new Set(group.midis)).sort((a, b) => b - a);
    const leadMidi = shiftOctaveToRange(
      uniqueDesc[0],
      LEAD_MIN_MIDI,
      LEAD_MAX_MIDI
    );

    const harmonySet = new Set<number>();
    for (let i = 1; i < uniqueDesc.length; i++) {
      const shifted = shiftOctaveToRange(
        uniqueDesc[i],
        HARMONY_MIN_MIDI,
        HARMONY_MAX_MIDI
      );
      if (shifted !== leadMidi) {
        harmonySet.add(shifted);
      }
      if (harmonySet.size >= MAX_HARMONY_NOTES) {
        break;
      }
    }

    const harmony =
      harmonySet.size > 0
        ? Array.from(harmonySet).sort((a, b) => a - b)
        : undefined;

    const nextGroup = selectedGroups[idx + 1];
    const beats = nextGroup
      ? clampBeats(nextGroup.startBeat - group.startBeat)
      : FINAL_NOTE_BEATS;

    return harmony ? { midi: leadMidi, beats, harmony } : { midi: leadMidi, beats };
  });

  const title = sanitizeMidiTitle(fileName);
  const subtitle = truncated
    ? `本地 MIDI · 已截取前 ${songNotes.length} 音（原 ${rawGroupCount} 音）`
    : `本地 MIDI · 共 ${songNotes.length} 音`;

  return {
    ok: true,
    rawGroupCount,
    truncated,
    song: {
      id: `local-midi-${Date.now()}`,
      title,
      subtitle,
      bpm,
      notes: songNotes,
    },
  };
}

/**
 * 浏览器端直接读取本地 File 并解析为 PianoSong（零网络请求）
 */
export async function parseMidiFile(file: File): Promise<MidiParseResult> {
  const metaError = validateMidiFileMeta(file);
  if (metaError) {
    return { ok: false, error: metaError };
  }

  try {
    const buffer = await file.arrayBuffer();
    return parseMidiArrayBuffer(buffer, file.name);
  } catch {
    return {
      ok: false,
      error: "读取本地 MIDI 文件失败，请重新选择后重试。",
    };
  }
}
