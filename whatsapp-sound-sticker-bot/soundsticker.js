// Building and sending WhatsApp "sound stickers" (an animated sticker that
// plays audio when tapped).
//
// WhatsApp has no official API for these. The wire format below was worked
// out by the community (see the SoundStick and sound-sticker-whatsapp
// projects, both MIT): the sticker is sent inside Message field 134
// (FutureProofMessage) -> 1 -> 26 (StickerMessage), and the StickerMessage
// carries an extra field 24 = 0 and field 26 = the uploaded AudioMessage.
// The WebP's EXIF JSON also carries "sound-sha256" (base64 SHA-256 of the .ogg).
// WhatsApp may change this at any time.

import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile, rm, stat, writeFile } from 'node:fs/promises';
import {
  proto,
  prepareWAMessageMedia,
  generateWAMessageFromContent,
} from '@whiskeysockets/baileys';

export const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
export const FFPROBE = process.env.FFPROBE_PATH || 'ffprobe';

const STICKER_SIZE = 512;
const MAX_WEBP_BYTES = 490 * 1024; // WhatsApp's limit for animated stickers is ~500 KB
const MAX_OGG_BYTES = 950 * 1000;
export const AUDIO_MIME = 'audio/ogg; codecs=opus';

// ---------------------------------------------------------------- ffmpeg

function run(cmd, args, { binary = false } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { windowsHide: true });
    const out = [];
    let err = '';
    p.stdout.on('data', (d) => out.push(d));
    p.stderr.on('data', (d) => { err += d; if (err.length > 20000) err = err.slice(-10000); });
    p.on('error', (e) => reject(new Error(`${cmd} failed to start: ${e.message}`)));
    p.on('close', (code) => {
      if (code !== 0) return reject(new Error(`${cmd} exited with ${code}: ${err.slice(-1500)}`));
      const buf = Buffer.concat(out);
      resolve(binary ? buf : buf.toString('utf8'));
    });
  });
}

export async function checkFfmpeg() {
  const enc = await run(FFMPEG, ['-hide_banner', '-encoders']);
  const missing = ['libwebp', 'libopus'].filter((e) => !enc.includes(e));
  if (missing.length) throw new Error(`ffmpeg is missing encoders: ${missing.join(', ')}`);
}

export async function probe(input) {
  const json = await run(FFPROBE, [
    '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', input,
  ]);
  const info = JSON.parse(json);
  const streams = info.streams || [];
  return {
    duration: Number(info.format?.duration) || 0,
    hasAudio: streams.some((s) => s.codec_type === 'audio'),
    hasVideo: streams.some((s) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1),
  };
}

const t = (n) => n.toFixed(3);

// أطول مدة للصورة المتحركة في الستيكر (الصوت ممكن يكون أطول)
const ANIM_SECONDS = 10;

async function makeOgg(input, start, dur, out, mono = ['-ac', '1']) {
  for (const [kbps, app] of [[48, 'audio'], [32, 'audio'], [24, 'audio'], [16, 'voip']]) {
    await run(FFMPEG, [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-ss', t(start), '-t', t(dur), '-i', input,
      '-vn', '-map', '0:a:0', ...mono, '-ar', '48000',
      '-c:a', 'libopus', '-b:a', `${kbps}k`, '-vbr', 'on', '-application', app,
      '-map_metadata', '-1', '-f', 'ogg', out,
    ]);
    if ((await stat(out)).size <= MAX_OGG_BYTES) return;
  }
  throw new Error('audio too large');
}

async function makeWebp(input, start, dur, out) {
  const fit =
    `scale=${STICKER_SIZE}:${STICKER_SIZE}:force_original_aspect_ratio=decrease,` +
    `format=rgba,pad=${STICKER_SIZE}:${STICKER_SIZE}:(ow-iw)/2:(oh-ih)/2:color=0x00000000,setsar=1`;
  for (const [fps, q] of [[15, 60], [12, 50], [10, 40], [8, 32], [6, 25], [5, 18]]) {
    const args = ['-hide_banner', '-loglevel', 'error', '-y', '-ss', t(start), '-t', t(dur), '-i', input];
    args.push(
      '-an', '-map', '0:v:0',
      '-vf', `fps=${fps},${fit}`,
      '-c:v', 'libwebp', '-lossless', '0', '-q:v', String(q),
      '-compression_level', '4', '-pix_fmt', 'yuva420p', '-loop', '0',
      '-f', 'webp', out,
    );
    await run(FFMPEG, args);
    if ((await stat(out)).size <= MAX_WEBP_BYTES) return;
  }
  throw new Error('sticker too large');
}

const MAX_STILL_BYTES = 100 * 1024; // واتساب: الستيكر الثابت أقل من 100KB

/** صورة -> ستيكر WebP ثابت 512×512 (الصورة جوه المربع والباقي شفاف). */
export async function makeStillWebp(input, out) {
  const fit =
    `scale=${STICKER_SIZE}:${STICKER_SIZE}:force_original_aspect_ratio=decrease,` +
    `format=rgba,pad=${STICKER_SIZE}:${STICKER_SIZE}:(ow-iw)/2:(oh-ih)/2:color=0x00000000,setsar=1`;
  for (const q of [80, 65, 50, 35, 20]) {
    await run(FFMPEG, [
      '-hide_banner', '-loglevel', 'error', '-y', '-i', input,
      '-frames:v', '1', '-vf', fit,
      '-c:v', 'libwebp', '-lossless', '0', '-q:v', String(q), '-compression_level', '4',
      '-f', 'webp', out,
    ]);
    if ((await stat(out)).size <= MAX_STILL_BYTES) return;
  }
  throw new Error('sticker too large');
}

// The loudest a sound may be and still count as silent: about -50 dB, where there is nothing to hear
const SILENCE = 100;
const SILENT = () => Object.assign(new Error('SILENT'), { code: 'SILENT' });
function peakOf(pcm) {
  let peak = 0;
  for (let i = 0; i + 1 < pcm.length; i += 2) peak = Math.max(peak, Math.abs(pcm.readInt16LE(i)));
  return peak;
}

/**
 * Nothing to hear in this file? A video can have a sound track that is just silence.
 * part: { start, duration } = look at this part of it only.
 */
export async function isSilent(input, part) {
  const at = part && clip(await probe(input), part.start, part.duration);
  const pcm = await run(FFMPEG, [
    '-hide_banner', '-loglevel', 'error', ...(at ? ['-ss', t(at.s), '-t', t(at.dur)] : []), '-i', input,
    '-vn', '-map', '0:a:0', '-f', 's16le', '-',
  ], { binary: true });
  return peakOf(pcm) < SILENCE;
}

// 64 bars, 0..100 (same as WhatsApp voice notes), of a sound that can be heard. Throws SILENT if it can't.
async function waveform(oggPath) {
  const pcm = await run(FFMPEG, [
    '-hide_banner', '-loglevel', 'error', '-i', oggPath,
    '-vn', '-f', 's16le', '-ac', '1', '-ar', '48000', '-',
  ], { binary: true });
  if (peakOf(pcm) < SILENCE) throw SILENT();
  const bars = 64;
  const samples = Math.floor(pcm.length / 2);
  const levels = new Array(bars).fill(0);
  if (samples) {
    const per = Math.max(1, Math.floor(samples / bars));
    for (let b = 0; b < bars; b++) {
      const from = b * per;
      const to = Math.min(samples, from + per);
      let sum = 0;
      for (let i = from; i < to; i++) sum += Math.abs(pcm.readInt16LE(i * 2));
      levels[b] = to > from ? sum / (to - from) : 0;
    }
  }
  const peak = Math.max(...levels) || 1;
  return Buffer.from(levels.map((v) => Math.min(100, Math.round((v / peak) * 100))));
}

// ---------------------------------------------------------------- WebP EXIF

// from: where the chunks start, for the ones inside a frame (a whole file starts with a 12-byte header)
function webpChunks(buf, from = 0) {
  if (!from && (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP')) {
    throw new Error('not a WebP file');
  }
  const chunks = [];
  let off = from || 12;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    chunks.push({ id, data: buf.subarray(off + 8, off + 8 + size) });
    off += 8 + size + (size & 1);
  }
  return chunks;
}

function chunk(id, data) {
  const head = Buffer.alloc(8);
  head.write(id, 0, 'ascii');
  head.writeUInt32LE(data.length, 4);
  return Buffer.concat([head, data, data.length & 1 ? Buffer.alloc(1) : Buffer.alloc(0)]);
}

function toWebp(chunks) {
  const body = Buffer.concat([Buffer.from('WEBP', 'ascii'), ...chunks.map((c) => chunk(c.id, c.data))]);
  const head = Buffer.alloc(8);
  head.write('RIFF', 0, 'ascii');
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
}

function exifPayload(meta) {
  const json = Buffer.from(JSON.stringify(meta), 'utf8');
  const h = Buffer.alloc(26);
  h.set([0x49, 0x49, 0x2a, 0x00], 0); // "II*\0" little-endian TIFF
  h.writeUInt32LE(8, 4); // first IFD
  h.writeUInt16LE(1, 8); // one entry
  h.writeUInt16LE(0x5741, 10); // tag "WA"
  h.writeUInt16LE(7, 12); // UNDEFINED
  h.writeUInt32LE(json.length, 14);
  h.writeUInt32LE(26, 18); // value right after the header
  h.writeUInt32LE(0, 22); // no next IFD
  return Buffer.concat([h, json]);
}

// A still WebP in the simple format has no VP8X header, and EXIF needs one.
function makeVp8x(chunks) {
  let w = 512;
  let h = 512;
  let flags = 0;
  const vp8 = chunks.find((c) => c.id === 'VP8 ');
  const vp8l = chunks.find((c) => c.id === 'VP8L');
  if (vp8 && vp8.data.length >= 10) {
    w = vp8.data.readUInt16LE(6) & 0x3fff;
    h = vp8.data.readUInt16LE(8) & 0x3fff;
  } else if (vp8l && vp8l.data.length >= 5) {
    const bits = vp8l.data.readUInt32LE(1);
    w = (bits & 0x3fff) + 1;
    h = ((bits >>> 14) & 0x3fff) + 1;
    flags |= 0x10; // may have alpha
  }
  const data = Buffer.alloc(10);
  data[0] = flags;
  data.writeUIntLE(w - 1, 4, 3);
  data.writeUIntLE(h - 1, 7, 3);
  return { id: 'VP8X', data };
}

/** { animated, width, height, frames, ms }: ms = how long the animation runs (0 = still) */
export function webpInfo(webp) {
  const chunks = webpChunks(webp);
  const { data } = chunks.find((c) => c.id === 'VP8X') || makeVp8x(chunks);
  const frames = chunks.filter((c) => c.id === 'ANMF');
  return {
    animated: chunks.some((c) => c.id === 'ANIM') || Boolean(data[0] & 0x02),
    width: data.readUIntLE(4, 3) + 1,
    height: data.readUIntLE(7, 3) + 1,
    frames: frames.length || 1,
    ms: frames.reduce((sum, f) => sum + f.data.readUIntLE(12, 3), 0),
  };
}

/** { seconds, channels } of an Ogg/Opus file, or null */
export function oggInfo(ogg) {
  const head = ogg.indexOf('OpusHead');
  const last = ogg.lastIndexOf('OggS');
  if (head < 0 || last < 0 || last + 14 > ogg.length) return null;
  const samples = Number(ogg.readBigInt64LE(last + 6)) - ogg.readUInt16LE(head + 10);
  return { seconds: Math.max(0, samples / 48000), channels: ogg[head + 9] };
}

/** The pages of an Ogg file, as copies that can be changed (then sealPage) */
function oggPages(ogg) {
  const pages = [];
  for (let at = 0; ogg.toString('latin1', at, at + 4) === 'OggS';) {
    const body = at + 27 + ogg[at + 26];
    const end = body + ogg.subarray(at + 27, body).reduce((sum, x) => sum + x, 0);
    pages.push(Buffer.from(ogg.subarray(at, end)));
    at = end;
  }
  return pages;
}
const CRC = Array.from({ length: 256 }, (_, i) => {
  let c = i << 24;
  for (let k = 0; k < 8; k++) c = c & 0x80000000 ? (c << 1) ^ 0x04c11db7 : c << 1;
  return c;
});
// The checksum covers the whole page, with its own 4 bytes as zeros
function sealPage(page) {
  page.writeUInt32LE(0, 22);
  page.writeInt32LE(page.reduce((c, x) => (c << 8) ^ CRC[(c >>> 24) ^ x], 0), 22);
  return page;
}

/** The first seconds of an Ogg/Opus sound. It is cut between two pages (a page is about a second), so nothing is re-encoded. */
export function cutOgg(ogg, seconds) {
  if (!(oggInfo(ogg)?.seconds > seconds)) return ogg;
  const end = seconds * 48000 + ogg.readUInt16LE(ogg.indexOf('OpusHead') + 10);
  const pages = oggPages(ogg);
  const time = (page) => Number(page.readBigInt64LE(6)); // where the sound is when the page ends
  const last = pages.findLastIndex((page) => time(page) > 0 && time(page) <= end);
  if (last < 0) return ogg;
  pages[last][5] |= 4; // "the sound ends here"
  sealPage(pages[last]);
  return Buffer.concat(pages.slice(0, last + 1));
}

/** The same sound in a different file: only the serial number of the stream changes */
export function copyOgg(ogg) {
  const serial = randomBytes(4);
  return Buffer.concat(oggPages(ogg).map((page) => {
    serial.forEach((x, i) => { page[14 + i] ^= x; });
    return sealPage(page);
  }));
}

// The chunks that hold the picture itself (transparency + image)
const isImage = (c) => c.id === 'ALPH' || c.id === 'VP8 ' || c.id === 'VP8L';

/**
 * A still sticker as an animated one: the same picture, untouched, in two equal frames.
 * A sticker pack has to be all animated or all still, so this lets a photo sticker join
 * a pack of animated ones.
 */
export function stillToAnimated(webp) {
  const chunks = webpChunks(webp);
  if (chunks.some((c) => c.id === 'ANIM')) return webp;
  const image = Buffer.concat(chunks.filter(isImage).map((c) => chunk(c.id, c.data)));
  if (!image.length) throw new Error('no image in the WebP file');
  const vp8x = Buffer.from((chunks.find((c) => c.id === 'VP8X') || makeVp8x(chunks)).data);
  vp8x[0] = (vp8x[0] & 0x10) | 0x02; // keep "has alpha", set "is animated"
  const head = Buffer.alloc(16); // x and y stay 0
  vp8x.copy(head, 6, 4, 10); // width - 1 and height - 1
  head.writeUIntLE(1000, 12, 3); // one second
  head[15] = 0x02; // draw the frame as is, no blending
  const frame = { id: 'ANMF', data: Buffer.concat([head, image]) };
  const loop = { id: 'ANIM', data: Buffer.alloc(6) }; // transparent background, loops forever
  return toWebp([{ id: 'VP8X', data: vp8x }, loop, frame, frame]);
}

/** A sticker smaller than size x size, in the middle of a transparent square of that size. The picture is not re-encoded. */
export function centred(webp, size) {
  const { width, height } = webpInfo(webp);
  if ((width === size && height === size) || width > size || height > size) return webp;
  return toWebp(webpChunks(stillToAnimated(webp)).map(({ id, data }) => {
    const d = Buffer.from(data);
    if (id === 'VP8X') {
      d[0] |= 0x10; // has transparent parts now
      d.writeUIntLE(size - 1, 4, 3);
      d.writeUIntLE(size - 1, 7, 3);
    } else if (id === 'ANMF') {
      // where the frame starts is saved as half the real distance
      d.writeUIntLE(d.readUIntLE(0, 3) + ((size - width) >> 2), 0, 3);
      d.writeUIntLE(d.readUIntLE(3, 3) + ((size - height) >> 2), 3, 3);
    }
    return { id, data: d };
  }));
}

/** The start of an animated sticker that is too long or too big for a pack, or null if less than two frames fit */
export function firstFrames(webp, maxMs, maxBytes) {
  let ms = 0;
  let bytes = 0;
  let frames = 0;
  const kept = webpChunks(webp).filter(({ id, data }) => {
    bytes += 8 + data.length + (data.length & 1);
    if (id !== 'ANMF') return true;
    ms += data.readUIntLE(12, 3);
    return ms <= maxMs && bytes <= maxBytes && ++frames;
  });
  return frames > 1 ? toWebp(kept) : null;
}

/**
 * A lighter copy of an animated sticker (half to two thirds of the size): some frames are left out, never
 * going below 5 per second, and the frames that stay keep their quality and fill the same time.
 * null = not possible: too few frames already, or its frames are not complete pictures on their own.
 */
export function lighter(webp) {
  const chunks = webpChunks(webp);
  const frames = chunks.filter((c) => c.id === 'ANMF').map((c) => c.data);
  const { width, height, ms } = webpInfo(webp);
  const fps = (frames.length * 1000) / ms;
  const every = fps >= 9.5 ? 2 : fps >= 7.4 ? 3 : 0; // which frames go: one of every 2, or one of every 3
  if (!every || frames.length < 6) return null;
  const alpha = (f) => webpChunks(f, 16).find((c) => c.id === 'ALPH')?.data || Buffer.alloc(0);
  const full = (f) => !f.readUIntLE(0, 6) && f.readUIntLE(6, 3) + 1 === width && f.readUIntLE(9, 3) + 1 === height;
  const first = alpha(frames[0]);
  const alone =
    frames.every((f) => f[15] & 2) || // replaces the frame before it
    frames.every((f) => f[15] & 1) || // cleared before the next one
    frames.every((f) => f.toString('latin1', 16, 20) !== 'VP8L' && alpha(f).equals(first)); // covers the same area
  if (!alone || !frames.every(full)) return null;
  const kept = [];
  let i = 0;
  let last;
  for (const c of chunks) {
    if (c.id !== 'ANMF') kept.push(c);
    else if (i++ % every !== every - 1) kept.push({ id: c.id, data: (last = Buffer.from(c.data)) });
    else last.writeUIntLE(last.readUIntLE(12, 3) + c.data.readUIntLE(12, 3), 12, 3);
  }
  return toWebp(kept);
}

/**
 * Fingerprint of the picture alone, whatever its label or container: the same for a sticker
 * in the gallery, the same sticker coming back from a phone, and its stillToAnimated version.
 */
export function pictureId(webp) {
  const chunks = webpChunks(webp);
  const frames = chunks.filter((c) => c.id === 'ANMF').map((c) => webpChunks(c.data, 16));
  const ids = (frames.length ? frames : [chunks]).map((list) => {
    const h = createHash('sha256');
    for (const c of list.filter(isImage)) h.update(c.data);
    return h.digest('hex');
  });
  return createHash('sha256').update(ids.filter((id, i) => id !== ids[i - 1]).join()).digest('hex');
}

export function addExif(webp, meta) {
  const chunks = webpChunks(webp).filter((c) => c.id !== 'EXIF');
  let vp8x = chunks.find((c) => c.id === 'VP8X');
  if (!vp8x) chunks.unshift((vp8x = makeVp8x(chunks)));
  const data = Buffer.from(vp8x.data);
  data[0] |= 0x08; // EXIF present
  vp8x.data = data;
  return toWebp([...chunks, { id: 'EXIF', data: exifPayload(meta) }]);
}

/**
 * Put the label WhatsApp shows under the sticker ("name • publisher") into the WebP,
 * along with the sound hash that links it to its audio. Done at send time, so a new
 * name applies to old stickers too.
 * source: the hash of the whole sound, when `ogg` is only a part of it.
 */
export function labelSticker(webp, ogg, { name, publisher, source, key }) {
  const id = createHash('sha256').update(`${name}|${publisher}|${key ?? ''}`).digest('hex');
  const meta = {
    'sticker-pack-id': `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20, 32)}`,
    'sticker-pack-name': name,
    'sticker-pack-publisher': publisher,
    emojis: [ogg ? '🔊' : '🙂'],
  };
  if (ogg) meta['sound-sha256'] = createHash('sha256').update(ogg).digest('base64');
  if (source) meta['source-sound-sha256'] = source;
  if (key != null) meta['meedo-sticker'] = String(key); // رقم الستيكر جوه المعرض، مش بيظهر لحد
  return addExif(webp, meta);
}

/** What is written in a sticker, or null */
export function readExif(webp) {
  const c = webpChunks(webp).find((x) => x.id === 'EXIF');
  try {
    const len = c.data.readUInt32LE(14);
    const off = c.data.readUInt32LE(18);
    return JSON.parse(c.data.subarray(off, off + len).toString('utf8'));
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- build

// The part of the video we want, kept inside the video's own length.
function clip(info, start, duration) {
  const total = info.duration || duration;
  const s = Math.min(Math.max(0, start), Math.max(0, total - 0.5));
  return { s, dur: Math.max(0.5, Math.min(duration, total - s)) };
}

/**
 * Only the sound of a video, to put on a photo.
 * Writes `oggPath` and returns { seconds, waveform }.
 */
export async function videoSound(input, oggPath, { start = 0, duration = 60 } = {}) {
  const info = await probe(input);
  if (!info.hasAudio) throw Object.assign(new Error('NO_AUDIO'), { code: 'NO_AUDIO' });
  const { s, dur } = clip(info, start, duration);
  return { seconds: Math.max(1, Math.round(dur)), waveform: (await makeSound(input, s, dur, oggPath)).toString('base64') };
}

// The sound of a video as an .ogg, and its waveform. Throws SILENT if there is nothing to hear.
async function makeSound(input, s, dur, oggPath) {
  await makeOgg(input, s, dur, oggPath);
  try {
    return await waveform(oggPath);
  } catch (e) {
    if (e.code !== 'SILENT') throw e;
    // left and right can be exact opposites, and mixing them gives silence: take one of them
    await makeOgg(input, s, dur, oggPath, ['-af', 'pan=mono|c0=c0']);
    return waveform(oggPath);
  }
}

/**
 * Turn a video into the two files a sound sticker needs.
 * Writes `${outBase}.webp` and `${outBase}.ogg` and returns { seconds, waveform }.
 */
export async function buildSoundSticker(input, { start = 0, duration, outBase, packName, publisher }) {
  const info = await probe(input);
  for (const [ok, code] of [[info.hasVideo, 'NO_VIDEO'], [info.hasAudio, 'NO_AUDIO']]) {
    if (!ok) throw Object.assign(new Error(code), { code });
  }
  const { s, dur } = clip(info, start, duration);

  const oggPath = `${outBase}.ogg`;
  const webpPath = `${outBase}.webp`;
  const wave = await makeSound(input, s, dur, oggPath);
  // الصوت بياخد المدة كلها (لحد دقيقة)، لكن الصورة المتحركة بتاخد أول ANIM_SECONDS بس
  // وبتلف مع الصوت، علشان الستيكر يفضل في حجم واتساب يقبله
  try {
    await makeWebp(input, s, Math.min(dur, ANIM_SECONDS), webpPath);
  } catch (e) {
    if (Math.min(dur, ANIM_SECONDS) <= 4) throw e;
    await makeWebp(input, s, 4, webpPath);
  }

  const ogg = await readFile(oggPath);
  const soundSha = createHash('sha256').update(ogg).digest('base64');
  const webp = addExif(await readFile(webpPath), {
    'sticker-pack-id': randomUUID(),
    'sticker-pack-name': packName,
    'sticker-pack-publisher': publisher,
    emojis: ['🔊'],
    'sound-sha256': soundSha,
  });
  await writeFile(webpPath, webp);

  return { seconds: Math.max(1, Math.round(dur)), waveform: wave.toString('base64') };
}

/** The moving picture of a video that has no sound: its sound comes later, from a voice */
export async function videoPicture(input, webpPath, { start = 0, duration = ANIM_SECONDS } = {}) {
  const info = await probe(input);
  if (!info.hasVideo) throw Object.assign(new Error('NO_VIDEO'), { code: 'NO_VIDEO' });
  const { s, dur } = clip(info, start, duration);
  try {
    await makeWebp(input, s, Math.min(dur, ANIM_SECONDS), webpPath);
  } catch (e) {
    if (Math.min(dur, ANIM_SECONDS) <= 4) throw e;
    await makeWebp(input, s, 4, webpPath);
  }
}

/**
 * The sound of a sticker someone sent: keep it if it's already Ogg/Opus that WhatsApp
 * takes, otherwise convert it. Writes `oggPath` and returns { seconds, waveform }.
 * Throws SILENT if there is nothing to hear.
 */
export async function importSound(input, oggPath, { mimetype = '', seconds, waveform: wave, maxSeconds = 60 } = {}) {
  const short = !seconds || Number(seconds) <= maxSeconds;
  if (/ogg/i.test(mimetype) && /opus/i.test(mimetype) && input.length <= MAX_OGG_BYTES && short) {
    await writeFile(oggPath, input);
  } else {
    const tmp = `${oggPath}.in`;
    await writeFile(tmp, input);
    try {
      const info = await probe(tmp);
      if (!info.hasAudio) throw Object.assign(new Error('NO_AUDIO'), { code: 'NO_AUDIO' });
      await makeOgg(tmp, 0, Math.min(info.duration || maxSeconds, maxSeconds), oggPath);
    } finally {
      await rm(tmp, { force: true });
    }
  }
  const secs = short && Number(seconds) ? Number(seconds) : Math.max(1, Math.round((await probe(oggPath)).duration));
  const bars = await waveform(oggPath); // also makes sure there is something to hear
  return { seconds: secs, waveform: (short && wave?.length ? Buffer.from(wave) : bars).toString('base64') };
}

// ---------------------------------------------------------------- protobuf patch

// sticker fileSha256 (base64) -> { audio, at }. Entries are kept for an hour so a
// re-send (when a phone asks for the message again) still carries the sound.
const pending = new Map();
const KEEP_MS = 60 * 60 * 1000;
function remember(key, audio) {
  const now = Date.now();
  for (const [k, v] of pending) if (now - v.at > KEEP_MS || pending.size > 500) pending.delete(k);
  pending.set(key, { audio, at: now });
}

function varint(n) {
  const out = [];
  while (n > 127) { out.push((n & 0x7f) | 0x80); n = Math.floor(n / 128); }
  out.push(n);
  return Buffer.from(out);
}
export const field = (no, bytes) => Buffer.concat([varint((no << 3) | 2), varint(bytes.length), bytes]);

// Incoming sound stickers: Baileys doesn't know field 134 and would drop it, so the
// message would look empty. We read it ourselves: the sticker becomes a normal
// message.stickerMessage, and its sound is kept by the sticker's hash (see soundOf).
const heard = new Map(); // sticker fileSha256 (base64) -> { audio, at }
const TAG_134 = Buffer.from([0xb2, 0x08]);

function readVarint(buf, pos) {
  let n = 0;
  let mul = 1;
  let b;
  do {
    b = buf[pos++];
    n += (b & 0x7f) * mul;
    mul *= 128;
  } while (b & 0x80 && pos < buf.length);
  return [n, pos];
}

/** The fields of a protobuf message: { no, bytes } for text, bytes and messages, { no, value } for numbers */
export function fieldsOf(buf) {
  const out = [];
  if (!buf) return out;
  let pos = 0;
  while (pos < buf.length) {
    let tag;
    [tag, pos] = readVarint(buf, pos);
    const no = Math.floor(tag / 8);
    const type = tag & 7;
    if (type === 0) {
      let value;
      [value, pos] = readVarint(buf, pos);
      out.push({ no, value });
    } else if (type === 1) pos += 8;
    else if (type === 5) pos += 4;
    else if (type === 2) {
      let len;
      [len, pos] = readVarint(buf, pos);
      out.push({ no, bytes: buf.subarray(pos, pos + len) });
      pos += len;
    } else break;
  }
  return out;
}

function readSoundSticker(bytes, message) {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (!message.stickerMessage && !buf.includes(TAG_134)) return;
  const top = fieldsOf(buf);
  let stickerBytes = message.stickerMessage ? top.find((f) => f.no === 26)?.bytes : null;
  if (!message.stickerMessage) {
    const wrapper = top.find((f) => f.no === 134);
    const inner = wrapper && fieldsOf(wrapper.bytes).find((f) => f.no === 1);
    stickerBytes = inner && fieldsOf(inner.bytes).find((f) => f.no === 26)?.bytes;
    if (!stickerBytes) return;
    message.stickerMessage = proto.Message.StickerMessage.decode(stickerBytes);
  }
  const audioBytes = stickerBytes && fieldsOf(stickerBytes).find((f) => f.no === 26)?.bytes;
  const sha = message.stickerMessage?.fileSha256;
  if (!audioBytes || !sha?.length) return;
  const now = Date.now();
  for (const [k, v] of heard) if (now - v.at > KEEP_MS || heard.size > 300) heard.delete(k);
  heard.set(Buffer.from(sha).toString('base64'), { audio: proto.Message.AudioMessage.decode(audioBytes), at: now });
}

/** The sound of a sticker that was sent to us (an AudioMessage), or null for a normal sticker. */
export function soundOf(stickerMessage) {
  const sha = stickerMessage?.fileSha256;
  return (sha?.length && heard.get(Buffer.from(sha).toString('base64'))?.audio) || null;
}

let patched = false;
export function installPatch() {
  if (patched) return;
  patched = true;
  const originalDecode = proto.Message.decode;
  proto.Message.decode = function decode(r, l, e) {
    let bytes = null;
    if (r instanceof Uint8Array) bytes = r;
    else if (r?.buf instanceof Uint8Array && l !== undefined) bytes = r.buf.subarray(r.pos, r.pos + l);
    const message = originalDecode.call(this, r, l, e);
    if (bytes) {
      try {
        readSoundSticker(bytes, message);
      } catch {
        // not a sound sticker we understand: leave the message as Baileys read it
      }
    }
    return message;
  };
  const original = proto.Message.encode;
  proto.Message.encode = function encode(message, writer) {
    const sticker = message?.stickerMessage;
    const audio = sticker?.fileSha256 && pending.get(Buffer.from(sticker.fileSha256).toString('base64'))?.audio;
    if (!audio) return original.call(this, message, writer);
    const rest = { ...message };
    delete rest.stickerMessage;
    const w = original.call(this, rest, writer);
    const stickerBytes = Buffer.from(proto.Message.StickerMessage.encode(sticker).finish());
    const audioBytes = Buffer.from(proto.Message.AudioMessage.encode(audio).finish());
    const withAudio = Buffer.concat([stickerBytes, varint(24 << 3), varint(0), field(26, audioBytes)]);
    w.uint32((134 << 3) | 2).bytes(field(1, field(26, withAudio)));
    return w;
  };
}

/** Upload the two files and send them to `jid` as one sound sticker. Returns the sent message. */
export async function sendSoundSticker(sock, jid, { webp, ogg, seconds, waveform: wave, animated = true }) {
  installPatch();
  const up = { upload: sock.waUploadToServer };
  const [s, a] = await Promise.all([
    prepareWAMessageMedia({ sticker: webp, isAnimated: animated }, up),
    prepareWAMessageMedia({ audio: ogg, mimetype: AUDIO_MIME, ptt: false, seconds }, up),
  ]);
  const sticker = s.stickerMessage;
  const raw = a.audioMessage;
  if (!sticker?.fileSha256 || !raw?.mediaKey || !(raw.directPath || raw.url)) {
    throw new Error('media upload incomplete');
  }
  Object.assign(sticker, {
    width: STICKER_SIZE,
    height: STICKER_SIZE,
    isAnimated: animated,
    stickerSentTs: Date.now(),
    isAvatar: false,
    isAiSticker: false,
    isLottie: false,
  });
  const audio = proto.Message.AudioMessage.create({
    url: raw.url,
    mimetype: AUDIO_MIME,
    fileSha256: raw.fileSha256,
    fileLength: raw.fileLength || ogg.length,
    seconds,
    mediaKey: raw.mediaKey,
    fileEncSha256: raw.fileEncSha256,
    directPath: raw.directPath,
    mediaKeyTimestamp: raw.mediaKeyTimestamp || Math.floor(Date.now() / 1000),
    waveform: Buffer.from(wave, 'base64'),
  });
  remember(Buffer.from(sticker.fileSha256).toString('base64'), audio);
  const msg = generateWAMessageFromContent(jid, { stickerMessage: sticker }, { userJid: sock.user?.id });
  await sock.relayMessage(jid, msg.message, { messageId: msg.key.id });
  return msg;
}

installPatch();

// exported for tests
export const _internal = { pending, heard, installPatch, fieldsOf };
