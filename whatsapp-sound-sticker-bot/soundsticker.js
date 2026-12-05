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
import { createHash, randomUUID } from 'node:crypto';
import { readFile, stat, writeFile } from 'node:fs/promises';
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
const AUDIO_MIME = 'audio/ogg; codecs=opus';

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

async function makeOgg(input, start, dur, out) {
  for (const [kbps, app] of [[48, 'audio'], [32, 'audio'], [24, 'audio'], [16, 'voip']]) {
    await run(FFMPEG, [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-ss', t(start), '-t', t(dur), '-i', input,
      '-vn', '-map', '0:a:0', '-ac', '1', '-ar', '48000',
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

// 64 bars, 0..100, from mono 16-bit PCM at 8 kHz (same as WhatsApp voice notes)
async function waveform(oggPath) {
  const pcm = await run(FFMPEG, [
    '-hide_banner', '-loglevel', 'error', '-i', oggPath,
    '-vn', '-f', 's16le', '-ac', '1', '-ar', '8000', '-',
  ], { binary: true });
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

function webpChunks(buf) {
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') {
    throw new Error('not a WebP file');
  }
  const chunks = [];
  let off = 12;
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

export function addExif(webp, meta) {
  const chunks = webpChunks(webp).filter((c) => c.id !== 'EXIF');
  const vp8x = chunks.find((c) => c.id === 'VP8X');
  if (!vp8x) throw new Error('expected an extended (animated) WebP');
  const data = Buffer.from(vp8x.data);
  data[0] |= 0x08; // EXIF present
  vp8x.data = data;
  const body = Buffer.concat([
    Buffer.from('WEBP', 'ascii'),
    ...chunks.map((c) => chunk(c.id, c.data)),
    chunk('EXIF', exifPayload(meta)),
  ]);
  const head = Buffer.alloc(8);
  head.write('RIFF', 0, 'ascii');
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
}

/**
 * Put the label WhatsApp shows under the sticker ("name • publisher") into the WebP,
 * along with the sound hash that links it to its audio. Done at send time, so a new
 * name applies to old stickers too.
 */
export function labelSticker(webp, ogg, { name, publisher }) {
  const id = createHash('sha256').update(`${name}|${publisher}`).digest('hex');
  return addExif(webp, {
    'sticker-pack-id': `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20, 32)}`,
    'sticker-pack-name': name,
    'sticker-pack-publisher': publisher,
    emojis: ['🔊'],
    'sound-sha256': createHash('sha256').update(ogg).digest('base64'),
  });
}

export function readExif(webp) {
  const c = webpChunks(webp).find((x) => x.id === 'EXIF');
  if (!c) return null;
  const len = c.data.readUInt32LE(14);
  const off = c.data.readUInt32LE(18);
  return JSON.parse(c.data.subarray(off, off + len).toString('utf8'));
}

// ---------------------------------------------------------------- build

/**
 * Turn a video into the two files a sound sticker needs.
 * Writes `${outBase}.webp` and `${outBase}.ogg` and returns { seconds, waveform }.
 */
export async function buildSoundSticker(input, { start = 0, duration, outBase, packName, publisher }) {
  const info = await probe(input);
  for (const [ok, code] of [[info.hasVideo, 'NO_VIDEO'], [info.hasAudio, 'NO_AUDIO']]) {
    if (!ok) throw Object.assign(new Error(code), { code });
  }
  const total = info.duration || duration;
  const s = Math.min(Math.max(0, start), Math.max(0, total - 0.5));
  const dur = Math.max(0.5, Math.min(duration, total - s));

  const oggPath = `${outBase}.ogg`;
  const webpPath = `${outBase}.webp`;
  await makeOgg(input, s, dur, oggPath);
  await makeWebp(input, s, dur, webpPath);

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

  return { seconds: Math.max(1, Math.round(dur)), waveform: (await waveform(oggPath)).toString('base64') };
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
const field = (no, bytes) => Buffer.concat([varint((no << 3) | 2), varint(bytes.length), bytes]);

let patched = false;
function installPatch() {
  if (patched) return;
  patched = true;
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
export async function sendSoundSticker(sock, jid, { webp, ogg, seconds, waveform: wave }) {
  installPatch();
  const up = { upload: sock.waUploadToServer };
  const [s, a] = await Promise.all([
    prepareWAMessageMedia({ sticker: webp, isAnimated: true }, up),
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
    isAnimated: true,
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

// exported for tests
export const _internal = { pending, installPatch };
