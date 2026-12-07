// باكدج ستيكرات واتساب (stickerPackMessage): رسالة واحدة فيها كل الستيكرات،
// اللي بيستلمها يدوس «إضافة» وكلهم يتضافوا عنده مرة واحدة.
//
// Baileys 7.0.1 ما بيعرفش يبعت الباكدجات، فالملف ده بيعمل اللي ناقص:
//   - zip فيه الستيكرات (كل واحد اسمه sha256 بتاعه) + أيقونة الباكدج
//   - تشفير ورفع الـ zip كنوع 'sticker-pack' (ومعاه صورة صغيرة 'thumbnail-sticker-pack' بنفس المفتاح)
//   - mediatype="sticker_pack" في الرسالة نفسها (ده بيضيفه patch-baileys.js)
//   - الصوت: كل ستيكر في الباكدج ليه audio (حقل 8 في StickerPackMessage.Sticker في نسخ واتساب الجديدة)
//     بيشاور على ملف ogg جوه نفس الـ zip. Baileys 7.0.1 ما يعرفش الحقل ده، فبنكتبه بإيدينا (تحت).
// الطريقة دي ماشية على اللي اتعمل في Baileys PR #1561، ولسه مش جزء رسمي من المكتبة.
import {
  MEDIA_HKDF_KEY_MAPPING,
  MEDIA_PATH_MAP,
  generateMessageIDV2,
  generateWAMessageFromContent,
  getMediaKeys,
  proto,
} from '@whiskeysockets/baileys';
import { createCipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';

export const PACK_MAX = 60; // أكتر عدد ستيكرات في الباكدج الواحد
export const STICKER_MAX_BYTES = 1024 * 1024; // ستيكر أكبر من كده بيبوّظ الباكدج كله
const THUMB = 252;

MEDIA_PATH_MAP['sticker-pack'] ??= '/mms/sticker-pack';
MEDIA_PATH_MAP['thumbnail-sticker-pack'] ??= '/mms/thumbnail-sticker-pack';
MEDIA_HKDF_KEY_MAPPING['sticker-pack'] ??= 'Sticker Pack';
MEDIA_HKDF_KEY_MAPPING['thumbnail-sticker-pack'] ??= 'Sticker Pack Thumbnail';

/** هل Baileys اللي متسطّب بيحط mediatype="sticker_pack"؟ (npm install بيشغّل patch-baileys.js) */
export function packSupported() {
  try {
    const require = createRequire(import.meta.url);
    const main = require.resolve('@whiskeysockets/baileys');
    const file = join(main, '..', 'Socket', 'messages-send.js');
    return readFileSync(file, 'utf8').includes("'sticker_pack'");
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ zip
/** zip من غير ضغط (stored)، نفس اللي واتساب بيعمله. entries: [{ name, data }] */
export function makeZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const fname = Buffer.from(name, 'utf8');
    const crc = crc32(data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // utf-8 names
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt16LE(0, 10); // time
    local.writeUInt16LE(0x21, 12); // date 1980-01-01
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(fname.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, fname, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4); // made by
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(fname.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, fname);
    offset += 30 + fname.length + data.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

// ------------------------------------------------------------------ رفع
/** يشفّر ويرفع ملف لسيرفرات واتساب (نفس طريقة Baileys، بس ينفع نختار المفتاح). */
async function upload(sock, data, mediaType, mediaKey = randomBytes(32)) {
  const { cipherKey, iv, macKey } = await getMediaKeys(mediaKey, mediaType);
  const aes = createCipheriv('aes-256-cbc', cipherKey, iv);
  const enc = Buffer.concat([aes.update(data), aes.final()]);
  const mac = createHmac('sha256', macKey).update(iv).update(enc).digest().subarray(0, 10);
  const body = Buffer.concat([enc, mac]);
  const fileSha256 = createHash('sha256').update(data).digest();
  const fileEncSha256 = createHash('sha256').update(body).digest();
  const path = join(tmpdir(), `${mediaType}-${randomBytes(8).toString('hex')}.enc`);
  writeFileSync(path, body);
  try {
    const res = await sock.waUploadToServer(path, {
      mediaType,
      fileEncSha256B64: fileEncSha256.toString('base64'),
      timeoutMs: 120_000,
    });
    if (!res?.directPath) throw new Error(`${mediaType} upload failed`);
    return { mediaKey, fileSha256, fileEncSha256, directPath: res.directPath, fileLength: data.length };
  } finally {
    rmSync(path, { force: true });
  }
}

// ------------------------------------------------------------------ صور
let sharpLib;
async function sharp() {
  if (sharpLib === undefined) {
    try {
      sharpLib = (await import('sharp')).default;
    } catch {
      sharpLib = null; // من غير sharp: الباكدج بيتبعت برضه، بس من غير صورة صغيرة
    }
  }
  return sharpLib;
}

async function coverImages(webp, trayType = 'webp') {
  const s = await sharp();
  if (!s) return { tray: webp, thumb: null, trayExt: 'webp' };
  try {
    const frame = s(webp, { pages: 1 }); // أول فريم بس لو الستيكر متحرك
    const small = frame.clone().resize(96, 96, { fit: 'contain', background: '#0000' });
    const tray = trayType === 'png' ? await small.png().toBuffer() : trayType === 'raw' ? webp : await small.webp().toBuffer();
    const thumb = await frame
      .clone()
      .resize(THUMB, THUMB, { fit: 'contain', background: '#ffffff' })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 80 })
      .toBuffer();
    return { tray, thumb, trayExt: trayType === 'png' ? 'png' : 'webp' };
  } catch {
    return { tray: webp, thumb: null, trayExt: 'webp' };
  }
}

const fileNameOf = (buf, ext = 'webp') => `${createHash('sha256').update(buf).digest('base64').replace(/\//g, '-')}.${ext}`;
export const AUDIO_MIME = 'audio/ogg; codecs=opus';

// ------------------------------------------------------------------ صوت الستيكر جوه الباكدج
// Sticker.audio = حقل 8: { fileName: 1, fileSha256: 2, mimetype: 3, waveform: 4 }
const soundOfFile = new Map(); // اسم ملف الستيكر في الـ zip -> بيانات الصوت بتاعه
let audioPatched = false;
function varint(n) {
  const out = [];
  while (n > 127) { out.push((n & 0x7f) | 0x80); n = Math.floor(n / 128); }
  out.push(n);
  return Buffer.from(out);
}
const field = (no, bytes) => Buffer.concat([varint((no << 3) | 2), varint(bytes.length), bytes]);
function installAudioField() {
  if (audioPatched) return;
  audioPatched = true;
  const S = proto.Message.StickerPackMessage.Sticker;
  if ('audio' in S.prototype) return; // نسخة Baileys جديدة بتعرفه لوحدها
  const encode = S.encode;
  S.encode = function (m, w) {
    const writer = encode.call(this, m, w);
    const a = m?.fileName && soundOfFile.get(m.fileName);
    if (a) {
      writer.uint32((8 << 3) | 2).bytes(Buffer.concat([
        field(1, Buffer.from(a.fileName)),
        field(2, a.fileSha256),
        field(3, Buffer.from(a.mimetype)),
        ...(a.waveform?.length ? [field(4, a.waveform)] : []),
      ]));
    }
    return writer;
  };
}

/**
 * يجهّز رسالة باكدج (من غير ما يبعتها).
 * stickers: [{ webp, animated, emojis?, ogg?, waveform? }] (لحد PACK_MAX، وكل واحد أقل من 1 ميجا)
 * ogg = صوت الستيكر (Ogg/Opus) وwaveform = Buffer، ولو موجودين الستيكر بيتضاف بصوته
 * opts (للتجربة): sound, contentsJson, tray ('webp' | 'png' | 'raw'), thumb
 */
export async function makeStickerPack(sock, {
  name, publisher, description = '', stickers, logger, emoji = '🔊',
  sound = true, contentsJson = false, tray: trayType = 'webp', thumb: withThumb = true,
  audioName: audioNaming = 'sha', audioExt = 'ogg', audioMime = AUDIO_MIME,
}) {
  const list = stickers.filter((s) => s.webp?.length && s.webp.length <= STICKER_MAX_BYTES).slice(0, PACK_MAX);
  if (!list.length) throw new Error('no stickers for the pack');
  const packId = generateMessageIDV2();
  const files = new Map(); // نفس الستيكر مرتين = ملف واحد
  for (const s of list) files.set(fileNameOf(s.webp), s);
  const cover = list.find((s) => !s.animated) || list[0];
  const { tray, thumb, trayExt } = await coverImages(cover.webp, trayType);
  const trayIconFileName = `${packId}.${trayExt}`;
  const emojisOf = (s) => (s.emojis?.length ? s.emojis : [emoji]); // واتساب عايز إيموجي واحد على الأقل لكل ستيكر
  const sounds = [];
  for (const [fileName, s] of files) {
    if (!sound || !s.ogg?.length) continue;
    installAudioField();
    // sha = اسم الصوت من البصمة بتاعته، same = نفس اسم الستيكر بامتداد الصوت
    const audioName = audioNaming === 'same' ? fileName.replace(/\.webp$/, `.${audioExt}`) : fileNameOf(s.ogg, audioExt);
    soundOfFile.set(fileName, {
      fileName: audioName,
      fileSha256: createHash('sha256').update(s.ogg).digest(),
      mimetype: audioMime,
      waveform: s.waveform,
    });
    sounds.push({ name: audioName, data: s.ogg });
  }
  const entries = [];
  if (contentsJson) {
    // نفس الملف اللي تطبيقات الستيكرات بتحطه (contents.json)
    const contents = {
      android_play_store_link: '',
      ios_app_store_link: '',
      sticker_packs: [{
        identifier: packId,
        name,
        publisher,
        tray_image_file: trayIconFileName,
        image_data_version: '1',
        avoid_cache: false,
        animated_sticker_pack: list.every((s) => s.animated),
        pack_description: description,
        stickers: [...files].map(([fileName, s]) => ({ image_file: fileName, emojis: emojisOf(s) })),
      }],
    };
    entries.push({ name: 'contents.json', data: Buffer.from(JSON.stringify(contents)) });
  }
  entries.push(...[...files].map(([fileName, s]) => ({ name: fileName, data: s.webp })), ...sounds, { name: trayIconFileName, data: tray });
  const zip = makeZip(entries);
  const up = await upload(sock, zip, 'sticker-pack');
  const msg = {
    stickerPackId: packId,
    name,
    publisher,
    packDescription: description,
    stickers: [...files].map(([fileName, s]) => ({
      fileName,
      isAnimated: Boolean(s.animated),
      emojis: emojisOf(s),
      accessibilityLabel: '',
      isLottie: false,
      mimetype: 'image/webp',
    })),
    fileLength: up.fileLength,
    fileSha256: up.fileSha256,
    fileEncSha256: up.fileEncSha256,
    mediaKey: up.mediaKey,
    directPath: up.directPath,
    mediaKeyTimestamp: Math.floor(Date.now() / 1000),
    trayIconFileName,
    stickerPackSize: zip.length,
    stickerPackOrigin: proto.Message.StickerPackMessage.StickerPackOrigin.USER_CREATED,
  };
  if (thumb && withThumb) {
    try {
      const t = await upload(sock, thumb, 'thumbnail-sticker-pack', up.mediaKey);
      Object.assign(msg, {
        thumbnailDirectPath: t.directPath,
        thumbnailSha256: t.fileSha256,
        thumbnailEncSha256: t.fileEncSha256,
        thumbnailHeight: THUMB,
        thumbnailWidth: THUMB,
        imageDataHash: createHash('sha256').update(thumb).digest('base64'),
      });
    } catch (e) {
      logger?.warn?.({ err: e.message }, 'sticker pack thumbnail upload failed');
    }
  }
  return proto.Message.StickerPackMessage.fromObject(msg);
}

/** يبعت باكدج جاهز (ينفع نفس الباكدج يتبعت لكذا حد من غير ما يترفع تاني). */
export async function sendStickerPack(sock, jid, stickerPackMessage) {
  const m = generateWAMessageFromContent(jid, { stickerPackMessage }, { userJid: sock.user?.id });
  await sock.relayMessage(jid, m.message, { messageId: m.key.id });
  return m;
}
