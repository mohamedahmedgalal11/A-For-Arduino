// باكدج ستيكرات واتساب (stickerPackMessage): رسالة واحدة فيها كل الستيكرات،
// اللي بيستلمها يدوس «إضافة» وكلهم يتضافوا عنده مرة واحدة.
//
// Baileys 7.0.1 ما بيعرفش يبعت الباكدجات، فالملف ده بيعمل اللي ناقص:
//   - zip فيه الستيكرات (كل واحد اسمه sha256 بتاعه) + أيقونة الباكدج
//   - تشفير ورفع الـ zip كنوع 'sticker-pack' (ومعاه صورة صغيرة 'thumbnail-sticker-pack' بنفس المفتاح)
//   - mediatype="sticker_pack" في الرسالة نفسها (ده بيضيفه patch-baileys.js)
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

async function coverImages(webp) {
  const s = await sharp();
  if (!s) return { tray: webp, thumb: null };
  try {
    const frame = s(webp, { pages: 1 }); // أول فريم بس لو الستيكر متحرك
    const tray = await frame.clone().resize(96, 96, { fit: 'contain', background: '#0000' }).webp().toBuffer();
    const thumb = await frame
      .clone()
      .resize(THUMB, THUMB, { fit: 'contain', background: '#ffffff' })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 80 })
      .toBuffer();
    return { tray, thumb };
  } catch {
    return { tray: webp, thumb: null };
  }
}

const fileNameOf = (webp) => `${createHash('sha256').update(webp).digest('base64').replace(/\//g, '-')}.webp`;

/**
 * يجهّز رسالة باكدج (من غير ما يبعتها).
 * stickers: [{ webp, animated, emojis? }] (لحد PACK_MAX، وكل واحد أقل من 1 ميجا)
 */
export async function makeStickerPack(sock, { name, publisher, description = '', stickers, logger }) {
  const list = stickers.filter((s) => s.webp?.length && s.webp.length <= STICKER_MAX_BYTES).slice(0, PACK_MAX);
  if (!list.length) throw new Error('no stickers for the pack');
  const packId = generateMessageIDV2();
  const files = new Map(); // نفس الستيكر مرتين = ملف واحد
  for (const s of list) files.set(fileNameOf(s.webp), s);
  const cover = list.find((s) => !s.animated) || list[0];
  const { tray, thumb } = await coverImages(cover.webp);
  const trayIconFileName = `${packId}.webp`;
  const zip = makeZip([
    ...[...files].map(([fileName, s]) => ({ name: fileName, data: s.webp })),
    { name: trayIconFileName, data: tray },
  ]);
  const up = await upload(sock, zip, 'sticker-pack');
  const msg = {
    stickerPackId: packId,
    name,
    publisher,
    packDescription: description,
    stickers: [...files].map(([fileName, s]) => ({
      fileName,
      isAnimated: Boolean(s.animated),
      emojis: s.emojis || [],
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
  if (thumb) {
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
