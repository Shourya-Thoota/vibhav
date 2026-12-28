// The real length of a dictation clip, read from the audio container itself (Batch 3B #30 follow-up). The client's own timer and the
// upload's size are not trusted: the server measures every clip before it may reach the transcription provider, and refuses one it
// cannot measure. Covers what MediaRecorder produces (WebM or Ogg with Opus, MP4 with AAC) and WAV.
//
// Where a container states its length in more than one place (an MP4's header and its sample tables, a WebM's Duration and its block
// times), the longest is used, so a clip cannot pass by understating one of them.

/** The clip's length in seconds, or null when the container is not recognised or its length cannot be read. */
export function audioDurationSeconds(buffer, type) {
  if (!buffer?.length) return null;
  try {
    if (type === "audio/webm") return webmDuration(buffer);
    if (type === "audio/ogg") return oggDuration(buffer);
    if (type === "audio/mp4") return mp4Duration(buffer);
    if (type === "audio/wav" || type === "audio/x-wav") return wavDuration(buffer);
  } catch {
    return null;
  }
  return null;
}

// ---- WebM (Matroska) ---------------------------------------------------------------------------------------------------------------
const EBML = { header: 0x1a45dfa3, segment: 0x18538067, info: 0x1549a966, timecodeScale: 0x2ad7b1, duration: 0x4489, cluster: 0x1f43b675, timecode: 0xe7, simpleBlock: 0xa3, blockGroup: 0xa0, block: 0xa1, blockDuration: 0x9b };
// Elements whose children are read in place. MediaRecorder writes the Segment and its Clusters with an unknown size, so they are never
// skipped by size: their children are simply read in turn.
const EBML_MASTERS = new Set([EBML.segment, EBML.info, EBML.cluster, EBML.blockGroup]);

function readVint(buffer, offset, keepMarker) {
  const first = buffer[offset];
  if (first === undefined || first === 0) return null;
  let length = 1;
  while (length <= 8 && !(first & (0x80 >> (length - 1)))) length += 1;
  if (length > 8 || offset + length > buffer.length) return null;
  let value = keepMarker ? first : first & (0xff >> length);
  let allOnes = value === (0xff >> length);
  for (let i = 1; i < length; i += 1) {
    value = value * 256 + buffer[offset + i];
    if (buffer[offset + i] !== 0xff) allOnes = false;
  }
  return { value, length, unknown: !keepMarker && allOnes };
}

function readUint(buffer, offset, size) {
  let value = 0;
  for (let i = 0; i < size; i += 1) value = value * 256 + buffer[offset + i];
  return value;
}

function webmDuration(buffer) {
  if (readUint(buffer, 0, 4) !== EBML.header) return null;
  let offset = 0;
  let scale = 1_000_000; // nanoseconds per timecode unit (the Matroska default)
  let declared = 0;
  let cluster = 0;
  let lastBlock = -Infinity;
  let blockEnd = -Infinity;
  while (offset < buffer.length) {
    const id = readVint(buffer, offset, true);
    if (!id) break;
    const size = readVint(buffer, offset + id.length, false);
    if (!size) break;
    const start = offset + id.length + size.length;
    if (EBML_MASTERS.has(id.value)) { offset = start; continue; }
    if (size.unknown) return null;
    const end = start + size.value;
    if (id.value === EBML.timecodeScale) scale = readUint(buffer, start, size.value) || scale;
    else if (id.value === EBML.duration) declared = size.value === 4 ? buffer.readFloatBE(start) : size.value === 8 ? buffer.readDoubleBE(start) : 0;
    else if (id.value === EBML.timecode) cluster = readUint(buffer, start, size.value);
    else if (id.value === EBML.simpleBlock || id.value === EBML.block) {
      const track = readVint(buffer, start, false);
      if (!track || start + track.length + 2 > buffer.length) return null;
      const time = cluster + buffer.readInt16BE(start + track.length);
      lastBlock = Math.max(lastBlock, time);
      blockEnd = Math.max(blockEnd, time);
    } else if (id.value === EBML.blockDuration) blockEnd = Math.max(blockEnd, lastBlock + readUint(buffer, start, size.value));
    offset = end;
  }
  if (lastBlock === -Infinity) return null; // no audio at all
  const units = Math.max(declared || 0, lastBlock, blockEnd);
  return (units * scale) / 1e9;
}

// ---- Ogg (Opus or Vorbis) ----------------------------------------------------------------------------------------------------------
function oggDuration(buffer) {
  let offset = 0;
  let rate = 0;
  let preSkip = 0;
  let granule = -1;
  let pages = 0;
  while (offset + 27 <= buffer.length) {
    if (buffer.toString("latin1", offset, offset + 4) !== "OggS") return null;
    const segments = buffer[offset + 26];
    if (offset + 27 + segments > buffer.length) return null;
    let body = 0;
    for (let i = 0; i < segments; i += 1) body += buffer[offset + 27 + i];
    const dataStart = offset + 27 + segments;
    if (pages === 0) {
      if (buffer.toString("latin1", dataStart, dataStart + 8) === "OpusHead") { rate = 48_000; preSkip = buffer.readUInt16LE(dataStart + 10); }
      else if (buffer.toString("latin1", dataStart + 1, dataStart + 7) === "vorbis" && buffer[dataStart] === 1) rate = buffer.readUInt32LE(dataStart + 12);
      else return null;
    }
    const position = buffer.readBigInt64LE(offset + 6);
    if (position >= 0n) granule = Math.max(granule, Number(position));
    pages += 1;
    offset = dataStart + body;
  }
  if (!rate || granule < 0) return null;
  return Math.max(0, granule - preSkip) / rate;
}

// ---- MP4 (plain or fragmented, as Safari's MediaRecorder writes it) ----------------------------------------------------------------
const MP4_CONTAINERS = new Set(["moov", "trak", "mdia", "minf", "stbl", "mvex", "moof", "traf"]);

function mp4Duration(buffer) {
  const found = { movie: 0, media: 0, samples: 0, timescale: 0, trexDuration: 0, fragmentEnd: 0, sawFtyp: false };
  walkBoxes(buffer, 0, buffer.length, found, null);
  if (!found.sawFtyp || !found.timescale) return null;
  const seconds = Math.max(found.movie, found.media / found.timescale, found.samples / found.timescale, found.fragmentEnd / found.timescale);
  return seconds > 0 ? seconds : null;
}

function fullBoxTimes(buffer, start) {
  // mvhd and mdhd: version 1 has 64-bit times and duration, version 0 has 32-bit ones.
  const version = buffer[start];
  return version === 1
    ? { timescale: buffer.readUInt32BE(start + 20), duration: Number(buffer.readBigUInt64BE(start + 24)) }
    : { timescale: buffer.readUInt32BE(start + 12), duration: buffer.readUInt32BE(start + 16) };
}

function walkBoxes(buffer, from, to, found, traf) {
  let offset = from;
  while (offset + 8 <= to) {
    let size = buffer.readUInt32BE(offset);
    const type = buffer.toString("latin1", offset + 4, offset + 8);
    let header = 8;
    if (size === 1) { size = Number(buffer.readBigUInt64BE(offset + 8)); header = 16; }
    else if (size === 0) size = to - offset;
    if (size < header || offset + size > to) {
      if (type === "mdat") break; // a payload cut short at the end; the tables before it are enough
      throw new Error("bad box");
    }
    const start = offset + header;
    const end = offset + size;
    if (type === "ftyp") found.sawFtyp = true;
    else if (type === "traf") {
      const fragment = { base: null, defaultDuration: found.trexDuration, total: 0 };
      walkBoxes(buffer, start, end, found, fragment);
      found.fragmentEnd = Math.max(found.fragmentEnd, (fragment.base ?? found.fragmentEnd) + fragment.total);
    } else if (MP4_CONTAINERS.has(type)) walkBoxes(buffer, start, end, found, traf);
    else if (type === "mvhd") { const t = fullBoxTimes(buffer, start); if (t.timescale) found.movie = Math.max(found.movie, t.duration / t.timescale); }
    else if (type === "mdhd") { const t = fullBoxTimes(buffer, start); if (!found.timescale) found.timescale = t.timescale; found.media = Math.max(found.media, t.duration); }
    else if (type === "stts") {
      const count = buffer.readUInt32BE(start + 4);
      let total = 0;
      for (let i = 0; i < count; i += 1) total += buffer.readUInt32BE(start + 8 + i * 8) * buffer.readUInt32BE(start + 12 + i * 8);
      found.samples = Math.max(found.samples, total);
    } else if (type === "trex") found.trexDuration = buffer.readUInt32BE(start + 12);
    else if (traf && type === "tfdt") traf.base = buffer[start] === 1 ? Number(buffer.readBigUInt64BE(start + 4)) : buffer.readUInt32BE(start + 4);
    else if (traf && type === "tfhd") {
      const flags = buffer.readUInt32BE(start) & 0xffffff;
      let at = start + 8;
      if (flags & 0x01) at += 8;
      if (flags & 0x02) at += 4;
      if (flags & 0x08) traf.defaultDuration = buffer.readUInt32BE(at);
    } else if (traf && type === "trun") {
      const flags = buffer.readUInt32BE(start) & 0xffffff;
      const count = buffer.readUInt32BE(start + 4);
      let at = start + 8;
      if (flags & 0x01) at += 4;
      if (flags & 0x04) at += 4;
      const perSample = [0x100, 0x200, 0x400, 0x800].filter((bit) => flags & bit).length * 4;
      for (let i = 0; i < count; i += 1) {
        traf.total += flags & 0x100 ? buffer.readUInt32BE(at) : traf.defaultDuration;
        at += perSample;
      }
    }
    offset = end;
  }
}

// ---- WAV ---------------------------------------------------------------------------------------------------------------------------
function wavDuration(buffer) {
  if (buffer.toString("latin1", 0, 4) !== "RIFF" || buffer.toString("latin1", 8, 12) !== "WAVE") return null;
  let offset = 12;
  let byteRate = 0;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString("latin1", offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (id === "fmt ") {
      const sampleRate = buffer.readUInt32LE(start + 4);
      byteRate = buffer.readUInt32LE(start + 8);
      const blockAlign = buffer.readUInt16LE(start + 12);
      if (!byteRate || byteRate !== sampleRate * blockAlign) return null; // a rate that disagrees with itself
    } else if (id === "data") {
      if (!byteRate) return null;
      // What is actually there: a streaming writer may leave the declared size at 0 or the maximum.
      const present = buffer.length - start;
      const bytes = size === 0 || size === 0xffffffff ? present : Math.min(size, present);
      return bytes / byteRate;
    }
    offset = start + size + (size % 2);
  }
  return null;
}
