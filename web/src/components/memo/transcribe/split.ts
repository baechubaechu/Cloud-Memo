// 긴 녹음을 1분쯤씩 따로 풀 수 있는 작은 소리 파일로 나눈다. 브라우저는 소리 파일을 통째로만 풀 수 있는데, 두 시간을
// 한꺼번에 풀면 메모리가 1GB 를 넘어 폰에서 앱이 꺼진다. 소리를 다시 압축하지 않고 안에 든 조각(프레임)을 나눠 담기만 한다.
// 조각들은 이어서 엔진에 넣으므로(worker.ts) 낱말 가운데서 나뉘어도 된다.

export const PART_SECONDS = 60;

export type AudioParts = { count: number; part: (index: number) => Uint8Array<ArrayBuffer> };

type Bytes = Uint8Array<ArrayBuffer>;

function concat(pieces: Uint8Array[]): Bytes {
  const out = new Uint8Array(pieces.reduce((sum, piece) => sum + piece.length, 0));
  let at = 0;
  for (const piece of pieces) {
    out.set(piece, at);
    at += piece.length;
  }
  return out;
}

const ascii = (bytes: Uint8Array, at: number, length: number) => String.fromCharCode(...bytes.subarray(at, at + length));

/** 나눌 줄 아는 형식이면 조각들, 아니면 null (통째로 푼다). */
export function splitAudio(bytes: Bytes, seconds = PART_SECONDS): AudioParts | null {
  try {
    const found = splitWebm(bytes, seconds) ?? splitMp4(bytes, seconds) ?? splitWav(bytes, seconds) ?? splitFrames(bytes, seconds);
    return found && found.count > 0 ? found : null;
  } catch {
    // 도중에 끊긴 파일 등. 통째로 풀어 본다.
    return null;
  }
}

// ---------- WebM (크롬·안드로이드의 녹음) ----------

const EBML = 0x1a45dfa3;
const SEGMENT = 0x18538067;
const INFO = 0x1549a966;
const TRACKS = 0x1654ae6b;
const TRACK_ENTRY = 0xae;
const CLUSTER = 0x1f43b675;
const TIMESTAMP = 0xe7;
const TIMESTAMP_SCALE = 0x2ad7b1;
const SIMPLE_BLOCK = 0xa3;
const BLOCK_GROUP = 0xa0;
const BLOCK = 0xa1;
/** 이 안의 것은 따로 훑는다. 크기를 모른다고 적힌 것도 이 둘뿐이다. */
const OPENED = [SEGMENT, CLUSTER];

type Element = { id: number; start: number; body: number; end: number };

function element(bytes: Uint8Array, start: number, limit: number): Element | null {
  const idLength = Math.clz32(bytes[start]) - 23;
  if (idLength > 4 || start + idLength >= limit) return null;
  let id = 0;
  for (let i = 0; i < idLength; i += 1) id = id * 256 + bytes[start + i];
  const at = start + idLength;
  const sizeLength = Math.clz32(bytes[at]) - 23;
  if (sizeLength > 8 || at + sizeLength > limit) return null;
  let size = bytes[at] & (0xff >> sizeLength);
  let unknown = size === 0xff >> sizeLength;
  for (let i = 1; i < sizeLength; i += 1) {
    size = size * 256 + bytes[at + i];
    unknown &&= bytes[at + i] === 0xff;
  }
  const body = at + sizeLength;
  return { id, start, body, end: unknown ? limit : body + size };
}

function uint(bytes: Uint8Array, { body, end }: Element): number {
  let value = 0;
  for (let at = body; at < end; at += 1) value = value * 256 + bytes[at];
  return value;
}

function uint32(value: number): Bytes {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value);
  return out;
}

function webmElement(id: number[], body: Uint8Array): Bytes {
  const size = new Uint8Array(8);
  new DataView(size.buffer).setBigUint64(0, BigInt(body.length));
  size[0] = 1;
  return concat([new Uint8Array(id), size, body]);
}

/** 소리 조각(SimpleBlock, BlockGroup) 안에서 시각이 적힌 곳. 트랙 번호(한 바이트) 다음의 두 바이트다. */
function blockTimeAt(bytes: Uint8Array, el: Element): number {
  let block = el;
  if (el.id === BLOCK_GROUP) for (let at = el.body; at < el.end && block.id !== BLOCK; at = block.end) block = element(bytes, at, el.end)!;
  return block.body + 1;
}

function splitWebm(bytes: Bytes, seconds: number): AudioParts | null {
  const first = element(bytes, 0, bytes.length);
  if (first?.id !== EBML) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  const head: Uint8Array[] = [];
  /** 조각의 시각은 묶음의 시각에 더한 값으로 적혀 있다. base: 원래 묶음의 시각, from: 이 묶음의 첫 소리의 시각 */
  type Cluster = { base: number; from: number; ranges: { start: number; end: number }[] };
  const parts: Cluster[][] = [];
  let scale = 1_000_000;
  let base = 0;
  let cluster: Cluster | null = null;
  for (let at = first.end; at < bytes.length; ) {
    const el = element(bytes, at, bytes.length);
    // 앱이 꺼져 끝이 잘린 것은 온전한 데까지만 쓴다.
    if (!el || (el.end > bytes.length && !OPENED.includes(el.id))) break;
    if (el.id === INFO) {
      for (let inner = el.body; inner < el.end; ) {
        const child = element(bytes, inner, el.end)!;
        if (child.id === TIMESTAMP_SCALE) scale = uint(bytes, child);
        inner = child.end;
      }
      head.push(webmElement([0x15, 0x49, 0xa9, 0x66], webmElement([0x2a, 0xd7, 0xb1], uint32(scale))));
    } else if (el.id === TRACKS) {
      let tracks = 0;
      for (let inner = el.body; inner < el.end; ) {
        const child = element(bytes, inner, el.end)!;
        if (child.id === TRACK_ENTRY) tracks += 1;
        inner = child.end;
      }
      // 영상이 같이 든 것은 통째로 푼다.
      if (tracks !== 1) return null;
      head.push(bytes.subarray(el.start, el.end));
    } else if (el.id === CLUSTER) cluster = null;
    else if (el.id === TIMESTAMP) base = uint(bytes, el);
    else if (el.id === SIMPLE_BLOCK || el.id === BLOCK_GROUP) {
      const time = base + view.getInt16(blockTimeAt(bytes, el));
      const part = parts[parts.length - 1];
      if (!part || (time - part[0].from) * scale >= seconds * 1e9) {
        cluster = null;
        parts.push([]);
      }
      if (!cluster) {
        cluster = { base, from: time, ranges: [] };
        parts[parts.length - 1].push(cluster);
      }
      const last = cluster.ranges[cluster.ranges.length - 1];
      if (last?.end === el.start) last.end = el.end;
      else cluster.ranges.push({ start: el.start, end: el.end });
    }
    at = OPENED.includes(el.id) ? el.body : el.end;
  }
  return {
    count: parts.length,
    part: (index) => {
      // 조각마다 0초에서 시작하게 시각을 고쳐 적는다.
      const body = parts[index].map(({ base: old, from, ranges }) => {
        const blocks = concat(ranges.map(({ start, end }) => bytes.subarray(start, end)));
        const times = new DataView(blocks.buffer);
        for (let at = 0; at < blocks.length; ) {
          const el = element(blocks, at, blocks.length)!;
          const time = blockTimeAt(blocks, el);
          times.setInt16(time, times.getInt16(time) + old - from);
          at = el.end;
        }
        return webmElement([0x1f, 0x43, 0xb6, 0x75], concat([webmElement([0xe7], uint32(from - parts[index][0].from)), blocks]));
      });
      return concat([bytes.subarray(0, first.end), webmElement([0x18, 0x53, 0x80, 0x67], concat([...head, ...body]))]);
    },
  };
}

// ---------- MP4, M4A (아이폰의 녹음, 갤럭시 음성 녹음 앱) ----------

const RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
const FRAME_SAMPLES = 1024;

type Box = { type: string; body: number; end: number };

function boxes(bytes: Uint8Array, from: number, to: number): Box[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  const found: Box[] = [];
  for (let at = from; at + 8 <= to; ) {
    let size = view.getUint32(at);
    let body = at + 8;
    if (size === 1) {
      size = Number(view.getBigUint64(at + 8));
      body += 8;
    } else if (size === 0) size = to - at;
    if (size < 8) break;
    found.push({ type: ascii(bytes, at + 4, 4), body, end: Math.min(at + size, to) });
    at += size;
  }
  return found;
}

/** AAC 의 설정: 주파수 번호와 채널 수. AAC 가 아니면 null. */
function aacConfig(bytes: Uint8Array, esds: Box): { rate: number; channels: number } | null {
  // 설명자: 번호, 길이(1~4바이트), 내용. 5번이 디코더의 설정이다.
  let at = esds.body + 4;
  while (at < esds.end) {
    const tag = bytes[at];
    at += 1;
    while (bytes[at] & 0x80) at += 1;
    at += 1;
    if (tag === 3) at += 3;
    else if (tag === 4) at += 13;
    else if (tag === 5) {
      const bits = (bytes[at] << 16) | (bytes[at + 1] << 8) | bytes[at + 2];
      const type = bits >> 19;
      const rate = (bits >> 15) & 15;
      const channels = (bits >> 11) & 15;
      // 2: AAC-LC, 5·29: 그 위에 고음을 더한 HE-AAC (속은 LC)
      return [2, 5, 29].includes(type) && rate < RATES.length && channels > 0 ? { rate, channels } : null;
    } else return null;
  }
  return null;
}

function splitMp4(bytes: Bytes, seconds: number): AudioParts | null {
  if (ascii(bytes, 4, 4) !== "ftyp") return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  const top = boxes(bytes, 0, bytes.length);
  const inside = (box: Box | undefined, ...path: string[]): Box | undefined =>
    path.reduce<Box | undefined>((at, type) => at && boxes(bytes, at.body, at.end).find((child) => child.type === type), box);
  const moov = top.find((box) => box.type === "moov");
  if (!moov) return null;
  const sound = boxes(bytes, moov.body, moov.end).find((box) => {
    const kind = box.type === "trak" && inside(box, "mdia", "hdlr");
    return kind && ascii(bytes, kind.body + 8, 4) === "soun";
  });
  const stbl = inside(sound, "mdia", "minf", "stbl");
  const stsd = inside(stbl, "stsd");
  const header = inside(sound, "tkhd");
  if (!stbl || !stsd || !header) return null;
  const track = view.getUint32(header.body + (bytes[header.body] === 1 ? 20 : 12));
  const entry = boxes(bytes, stsd.body + 8, stsd.end)[0];
  if (entry?.type !== "mp4a") return null;
  // 퀵타임의 옛 형식은 설정 앞에 값이 더 있다.
  const extra = [0, 16, 36][view.getUint16(entry.body + 8)] ?? 0;
  const inner = boxes(bytes, entry.body + 28 + extra, entry.end);
  const esds = inner.find((box) => box.type === "esds") ?? inside(inner.find((box) => box.type === "wave"), "esds");
  const config = esds && aacConfig(bytes, esds);
  if (!config) return null;

  const frames: { at: number; size: number }[] = [];
  const sizes = inside(stbl, "stsz");
  const places = inside(stbl, "stco") ?? inside(stbl, "co64");
  const groups = inside(stbl, "stsc");
  if (sizes && places && groups) {
    const same = view.getUint32(sizes.body + 4);
    const count = view.getUint32(sizes.body + 8);
    const runs = view.getUint32(groups.body + 4);
    const wide = places.type === "co64";
    let run = 0;
    for (let chunk = 0; chunk < view.getUint32(places.body + 4) && frames.length < count; chunk += 1) {
      while (run + 1 < runs && view.getUint32(groups.body + 8 + (run + 1) * 12) <= chunk + 1) run += 1;
      let at = wide ? Number(view.getBigUint64(places.body + 8 + chunk * 8)) : view.getUint32(places.body + 8 + chunk * 4);
      for (let left = view.getUint32(groups.body + 12 + run * 12); left > 0 && frames.length < count; left -= 1) {
        const size = same || view.getUint32(sizes.body + 12 + frames.length * 4);
        frames.push({ at, size });
        at += size;
      }
    }
  }
  // 녹음하면서 조금씩 적은 파일(아이폰)은 뒤에 조각이 이어진다.
  for (const moof of top.filter((box) => box.type === "moof")) {
    const moofStart = moof.body - 8;
    for (const traf of boxes(bytes, moof.body, moof.end).filter((box) => box.type === "traf")) {
      const children = boxes(bytes, traf.body, traf.end);
      const tfhd = children.find((box) => box.type === "tfhd");
      if (!tfhd || view.getUint32(tfhd.body + 4) !== track) continue;
      const flags = view.getUint32(tfhd.body) & 0xffffff;
      let at = tfhd.body + 8;
      let base = moofStart;
      if (flags & 1) {
        base = Number(view.getBigUint64(at));
        at += 8;
      }
      if (flags & 2) at += 4;
      if (flags & 8) at += 4;
      const usual = flags & 16 ? view.getUint32(at) : 0;
      let next = base;
      for (const trun of children.filter((box) => box.type === "trun")) {
        const has = view.getUint32(trun.body) & 0xffffff;
        let pos = trun.body + 8;
        if (has & 1) {
          next = base + view.getInt32(pos);
          pos += 4;
        }
        if (has & 4) pos += 4;
        for (let left = view.getUint32(trun.body + 4); left > 0; left -= 1) {
          if (has & 0x100) pos += 4;
          let size = usual;
          if (has & 0x200) {
            size = view.getUint32(pos);
            pos += 4;
          }
          if (has & 0x400) pos += 4;
          if (has & 0x800) pos += 4;
          if (!size) return null;
          frames.push({ at: next, size });
          next += size;
        }
      }
    }
  }
  const whole = frames.filter((frame) => frame.at + frame.size <= bytes.length);
  const perPart = Math.max(1, Math.round((seconds * RATES[config.rate]) / FRAME_SAMPLES));
  return {
    count: Math.ceil(whole.length / perPart),
    // 프레임마다 짧은 머리말(ADTS)을 붙이면 그대로 .aac 파일이 된다.
    part: (index) =>
      concat(
        whole.slice(index * perPart, (index + 1) * perPart).flatMap(({ at, size }) => {
          const length = size + 7;
          return [
            new Uint8Array([
              0xff,
              0xf1,
              (1 << 6) | (config.rate << 2) | (config.channels >> 2),
              ((config.channels & 3) << 6) | (length >> 11),
              (length >> 3) & 0xff,
              ((length & 7) << 5) | 0x1f,
              0xfc,
            ]),
            bytes.subarray(at, at + size),
          ];
        }),
      ),
  };
}

// ---------- WAV ----------

function splitWav(bytes: Bytes, seconds: number): AudioParts | null {
  if (ascii(bytes, 0, 4) !== "RIFF" || ascii(bytes, 8, 4) !== "WAVE") return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  let format: Uint8Array | null = null;
  for (let at = 12; at + 8 <= bytes.length; ) {
    const size = view.getUint32(at + 4, true);
    const body = at + 8;
    if (ascii(bytes, at, 4) === "fmt ") format = bytes.subarray(at, body + size);
    if (ascii(bytes, at, 4) === "data" && format) {
      const end = Math.min(body + size, bytes.length);
      const perSecond = new DataView(format.buffer, format.byteOffset).getUint32(16, true);
      const align = new DataView(format.buffer, format.byteOffset).getUint16(20, true);
      const step = Math.floor((perSecond * seconds) / align) * align;
      if (!step) return null;
      const head = format;
      return {
        count: Math.ceil((end - body) / step),
        part: (index) => {
          const data = bytes.subarray(body + index * step, Math.min(body + (index + 1) * step, end));
          const sizes = new DataView(new ArrayBuffer(8));
          sizes.setUint32(0, 4 + head.length + 8 + data.length, true);
          sizes.setUint32(4, data.length, true);
          const text = new TextEncoder();
          return concat([text.encode("RIFF"), new Uint8Array(sizes.buffer, 0, 4), text.encode("WAVE"), head, text.encode("data"), new Uint8Array(sizes.buffer, 4, 4), data]);
        },
      };
    }
    at = body + size + (size % 2);
  }
  return null;
}

// ---------- MP3, AAC: 프레임이 그냥 이어진 파일 ----------

const MP3_RATES = [44100, 48000, 32000];
const MP3_KBPS: Record<string, number[]> = {
  "1-1": [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
  "1-2": [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
  "1-3": [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  "2-1": [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
  "2-2": [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};

/** at 에서 시작하는 프레임의 길이와 초. 프레임이 아니면 null. */
function frameAt(bytes: Uint8Array, at: number): { length: number; seconds: number } | null {
  if (at + 7 > bytes.length || bytes[at] !== 0xff || (bytes[at + 1] & 0xe0) !== 0xe0) return null;
  const layerBits = (bytes[at + 1] >> 1) & 3;
  if (layerBits === 0) {
    const rate = RATES[(bytes[at + 2] >> 2) & 15];
    const length = ((bytes[at + 3] & 3) << 11) | (bytes[at + 4] << 3) | (bytes[at + 5] >> 5);
    return (bytes[at + 1] & 0xf0) === 0xf0 && rate && length > 7 ? { length, seconds: (FRAME_SAMPLES * ((bytes[at + 6] & 3) + 1)) / rate } : null;
  }
  const version = (bytes[at + 1] >> 3) & 3;
  const layer = 4 - layerBits;
  const first = version === 3;
  const kbps = MP3_KBPS[first ? `1-${layer}` : layer === 1 ? "2-1" : "2-2"][bytes[at + 2] >> 4];
  const rate = MP3_RATES[(bytes[at + 2] >> 2) & 3] / (first ? 1 : version === 2 ? 2 : 4);
  if (version === 1 || !kbps || !rate) return null;
  const padding = (bytes[at + 2] >> 1) & 1;
  const samples = layer === 1 ? 384 : layer === 3 && !first ? 576 : 1152;
  const length = layer === 1 ? (Math.floor((12000 * kbps) / rate) + padding) * 4 : Math.floor(((samples / 8) * 1000 * kbps) / rate) + padding;
  return { length, seconds: samples / rate };
}

function splitFrames(bytes: Bytes, seconds: number): AudioParts | null {
  let at = 0;
  // 앞에 붙은 제목과 표지 그림(ID3)
  while (ascii(bytes, at, 3) === "ID3") at += 10 + ((bytes[at + 6] << 21) | (bytes[at + 7] << 14) | (bytes[at + 8] << 7) | bytes[at + 9]);
  const starts: number[] = [];
  let spent = seconds;
  let end = at;
  for (let frame = frameAt(bytes, at); frame && at + frame.length <= bytes.length; frame = frameAt(bytes, at)) {
    if (spent >= seconds) {
      starts.push(at);
      spent = 0;
    }
    spent += frame.seconds;
    at += frame.length;
    end = at;
  }
  // 중간에 모르는 것이 나오면 나머지를 잃으므로 통째로 푼다. 끝의 꼬리표(ID3v1, APE)는 괜찮다.
  if (!starts.length || bytes.length - end > 64 * 1024) return null;
  return { count: starts.length, part: (index) => bytes.slice(starts[index], starts[index + 1] ?? end) };
}
