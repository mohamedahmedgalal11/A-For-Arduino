// باكدج ستيكرات واتساب: رسالة واحدة فيها كل الستيكرات بأصواتها، واللي بيستلمها بيضيفهم مرة واحدة.
//
// الباكدج = ملف zip متشفّر جواه الستيكرات (webp) وأصواتها (ogg) وأيقونة، ومعاه رسالة بتوصفه
// (StickerPackMessage، حقل 86). Baileys 7.0.1 بيعرف الرسالة دي بس ما بيعرفش يعملها، وناقصه 3 حاجات:
//   - صوت كل ستيكر: Sticker.audio (حقل 8) = { fileName: 1, fileSha256: 2, mimetype: 3, waveform: 4 }
//   - الباكدج اللي فيه صوت بيتلف جوه audioStickerPackMessage (حقل 142)، زي ما ستيكر الصوت لوحده بيتلف
//     جوه حقل 134. من غير اللفة دي الباكدج بيوصل بس الموبايل ما بياخدش الصوت.
//   - mediatype="sticker_pack" على الرسالة نفسها، وده بيضيفه patch-baileys.js مع npm install
// أول اتنين بنكتبهم هنا بإيدينا. الشكل ده من تعريفات رسايل واتساب الجديدة ومش متوثّق رسمي،
// فممكن واتساب يغيّره في أي وقت (/packtest بيجرّب كذا طريقة).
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
import { AUDIO_MIME, field, fieldsOf } from './soundsticker.js';

export const PACK_MAX = 60; // أكتر عدد ستيكرات في الباكدج الواحد
export const PACK_MAX_BYTES = 16 * 1024 * 1024; // أكبر من كده بيتقسم باكدجين، علشان الرفع ما يطوّلش
export const FILE_MAX_BYTES = 1000 * 1000; // أكبر ملف (ستيكر أو صوت) واتساب بيفتحه من الباكدج

const ORIGIN = proto.Message.StickerPackMessage.StickerPackOrigin;
/**
 * طرق حط الصوت جوه الباكدج. 1 هي الأساسية، والباقي بيتجرّب بـ /packtest لو هي ما اشتغلتش.
 * wrap: رقم الحقل اللي الباكدج بيتلف جواه (0 = من غير لفة)
 * naming: اسم ملف الصوت: sha = من بصمته، same = نفس اسم الستيكر
 */
export const FORMATS = {
  1: { wrap: 142, naming: 'sha', ext: 'ogg', mime: AUDIO_MIME, origin: ORIGIN.USER_CREATED },
  2: { wrap: 142, naming: 'same', ext: 'ogg', mime: AUDIO_MIME, origin: ORIGIN.THIRD_PARTY },
  3: { wrap: 0, naming: 'sha', ext: 'ogg', mime: AUDIO_MIME, origin: ORIGIN.USER_CREATED },
};

MEDIA_PATH_MAP['sticker-pack'] ??= '/mms/sticker-pack';
MEDIA_PATH_MAP['thumbnail-sticker-pack'] ??= '/mms/thumbnail-sticker-pack';
MEDIA_HKDF_KEY_MAPPING['sticker-pack'] ??= 'Sticker Pack';
MEDIA_HKDF_KEY_MAPPING['thumbnail-sticker-pack'] ??= 'Sticker Pack Thumbnail';

/** Baileys اللي متسطّب بيحط mediatype="sticker_pack"؟ (npm install بيشغّل patch-baileys.js) */
export function packSupported() {
  try {
    const main = createRequire(import.meta.url).resolve('@whiskeysockets/baileys');
    return readFileSync(join(main, '..', 'Socket', 'messages-send.js'), 'utf8').includes("'sticker_pack'");
  } catch {
    return false;
  }
}

const sha256 = (buf) => createHash('sha256').update(buf).digest();
const fileNameOf = (buf, ext) => `${sha256(buf).toString('base64').replace(/\//g, '-')}.${ext}`;

// ------------------------------------------------------------------ zip
/** zip من غير ضغط، زي اللي واتساب بيعمله. entries: [{ name, data }] ونفس الاسم مرتين بيتحط مرة واحدة */
export function makeZip(entries) {
  const files = [...new Map(entries.map((e) => [e.name, e])).values()];
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of files) {
    const fname = Buffer.from(name, 'utf8');
    const crc = crc32(data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x21, 12); // date 1980-01-01
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(fname.length, 26);
    locals.push(local, fname, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4); // made by
    central.writeUInt16LE(20, 6);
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
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

/** أسماء الملفات اللي جوه zip */
export function zipNames(zip) {
  const names = [];
  for (let i = zip.indexOf('PK\x01\x02'); i >= 0 && i + 46 <= zip.length; i = zip.indexOf('PK\x01\x02', i + 46)) {
    names.push(zip.subarray(i + 46, i + 46 + zip.readUInt16LE(i + 28)).toString());
  }
  return names;
}

// ------------------------------------------------------------------ رفع
/** يشفّر ويرفع ملف لسيرفرات واتساب (نفس طريقة Baileys، بس ينفع نختار المفتاح) */
async function upload(sock, data, mediaType, mediaKey = randomBytes(32)) {
  const { cipherKey, iv, macKey } = await getMediaKeys(mediaKey, mediaType);
  const aes = createCipheriv('aes-256-cbc', cipherKey, iv);
  const enc = Buffer.concat([aes.update(data), aes.final()]);
  const mac = createHmac('sha256', macKey).update(iv).update(enc).digest().subarray(0, 10);
  const body = Buffer.concat([enc, mac]);
  const fileEncSha256 = sha256(body);
  const path = join(tmpdir(), `${mediaType}-${randomBytes(8).toString('hex')}.enc`);
  writeFileSync(path, body);
  try {
    const res = await sock.waUploadToServer(path, {
      mediaType,
      fileEncSha256B64: fileEncSha256.toString('base64'),
      timeoutMs: 120_000, // النت واقف خالص كل الوقت ده، مش مدة الرفع كلها
    });
    if (!res?.directPath) throw new Error(`${mediaType} upload failed`);
    return { mediaKey, fileSha256: sha256(data), fileEncSha256, directPath: res.directPath, fileLength: data.length };
  } finally {
    rmSync(path, { force: true });
  }
}

// ------------------------------------------------------------------ صور
const TRAY = 96;
const THUMB = 252;
let sharpLib;
async function coverImages(webp) {
  // من غير sharp: الباكدج بيتبعت برضه، بس من غير الصورة الصغيرة
  sharpLib ??= import('sharp').then((m) => m.default, () => null);
  const sharp = await sharpLib;
  try {
    const frame = sharp(webp, { pages: 1 }); // أول فريم بس لو الستيكر متحرك
    const tray = await frame.clone().resize(TRAY, TRAY, { fit: 'contain', background: '#0000' }).png().toBuffer();
    const thumb = await frame
      .clone()
      .resize(THUMB, THUMB, { fit: 'contain', background: '#ffffff' })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 80 })
      .toBuffer();
    return { tray, trayExt: 'png', thumb };
  } catch {
    return { tray: webp, trayExt: 'webp', thumb: null };
  }
}

// ------------------------------------------------------------------ الكتابة والقراية بشكل واتساب
// الباكدجات اللي عملناها: بنفضل فاكرين صوت كل ستيكر، علشان لو موبايل طلب الرسالة تاني تتبعتله بصوتها
const made = new Map(); // stickerPackId -> { wrap, audio: Map(اسم ملف الستيكر -> حقل الصوت جاهز) }
const received = new Map(); // بصمة ملف باكدج وصلنا -> { bytes, wrap }
let writing = null; // الباكدج اللي بيتكتب دلوقتي (الكتابة كلها بتحصل مرة واحدة من غير انتظار)

function installPatch() {
  const { Message } = proto;
  const { StickerPackMessage } = Message;

  const encodeSticker = StickerPackMessage.Sticker.encode;
  StickerPackMessage.Sticker.encode = function encode(sticker, writer) {
    const w = encodeSticker.call(this, sticker, writer);
    const audio = writing?.audio.get(sticker?.fileName);
    if (audio) w.uint32((8 << 3) | 2).bytes(audio);
    return w;
  };

  const encodeMessage = Message.encode;
  Message.encode = function encode(message, writer) {
    const pack = message?.stickerPackMessage;
    const extra = pack && made.get(pack.stickerPackId);
    if (!extra) return encodeMessage.call(this, message, writer);
    const rest = { ...message };
    delete rest.stickerPackMessage;
    const w = encodeMessage.call(this, rest, writer);
    writing = extra;
    try {
      const bytes = Buffer.from(StickerPackMessage.encode(pack).finish());
      if (extra.wrap) w.uint32((extra.wrap << 3) | 2).bytes(field(1, field(86, bytes)));
      else w.uint32((86 << 3) | 2).bytes(bytes);
    } finally {
      writing = null;
    }
    return w;
  };

  const decodeMessage = Message.decode;
  Message.decode = function decode(r, l, e) {
    let bytes = null;
    if (r instanceof Uint8Array) bytes = r;
    else if (r?.buf instanceof Uint8Array && l !== undefined) bytes = r.buf.subarray(r.pos, r.pos + l);
    const message = decodeMessage.call(this, r, l, e);
    try {
      if (bytes) readPack(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), message);
    } catch {
      // مش باكدج نفهمه: الرسالة تفضل زي ما Baileys قراها
    }
    return message;
  };
}

// باكدج وصلنا: نحتفظ ببياناته الأصلية (Baileys بيرمي الحقول اللي ما يعرفهاش زي الصوت)، ولو ملفوف نفك اللفة
const KNOWN_FIELDS = 114; // آخر حقل في الرسايل Baileys 7.0.1 يعرفه
function readPack(buf, message) {
  const top = fieldsOf(buf);
  const pack = message.stickerPackMessage && top.find((f) => f.no === 86);
  if (pack) return remember(message.stickerPackMessage, pack.bytes, 0);
  for (const f of top) {
    if (f.no <= KNOWN_FIELDS) continue;
    const inner = fieldsOf(f.bytes).find((x) => x.no === 1);
    const wrapped = inner && fieldsOf(inner.bytes).find((x) => x.no === 86);
    if (!wrapped) continue;
    message.stickerPackMessage = proto.Message.StickerPackMessage.decode(wrapped.bytes);
    return remember(message.stickerPackMessage, wrapped.bytes, f.no);
  }
}
const idOf = (pack) => Buffer.from(pack?.fileEncSha256 || '').toString('base64');
function remember(pack, bytes, wrap) {
  received.set(idOf(pack), { bytes: Buffer.from(bytes), wrap });
  if (received.size > 20) received.delete(received.keys().next().value);
}

installPatch();

// ------------------------------------------------------------------ عمل الباكدج
/**
 * يعمل باكدج ويرفعه (من غير ما يبعته).
 * stickers: [{ webp, animated, emojis, ogg?, waveform? }] من 1 لـ PACK_MAX، وكل ملف أقل من FILE_MAX_BYTES.
 * كلهم متحركين أو كلهم ثابتين، وكل واحد ليه إيموجي على الأقل، وإلا الموبايل ممكن ما يعرضش الباكدج.
 */
export async function makeStickerPack(sock, { name, publisher, stickers, format = FORMATS[1], logger }) {
  if (!stickers.length || stickers.length > PACK_MAX) throw new Error(`a pack takes 1 to ${PACK_MAX} stickers`);
  const packId = generateMessageIDV2();
  const { tray, trayExt, thumb } = await coverImages(stickers[0].webp);
  const trayIconFileName = `${packId}.${trayExt}`;
  const images = [];
  const sounds = [];
  const audio = new Map();
  for (const s of stickers) {
    s.fileName = fileNameOf(s.webp, 'webp');
    images.push({ name: s.fileName, data: s.webp });
    if (!s.ogg?.length) continue;
    const audioName = format.naming === 'same' ? s.fileName.replace(/webp$/, format.ext) : fileNameOf(s.ogg, format.ext);
    sounds.push({ name: audioName, data: s.ogg });
    audio.set(s.fileName, Buffer.concat([
      field(1, Buffer.from(audioName)),
      field(2, sha256(s.ogg)),
      field(3, Buffer.from(format.mime)),
      ...(s.waveform?.length ? [field(4, s.waveform)] : []),
    ]));
  }
  const zip = makeZip([...images, ...sounds, { name: trayIconFileName, data: tray }]);
  const up = await upload(sock, zip, 'sticker-pack');
  const msg = {
    stickerPackId: packId,
    name,
    publisher,
    packDescription: '',
    stickers: stickers.map((s) => ({
      fileName: s.fileName,
      isAnimated: Boolean(s.animated),
      emojis: s.emojis,
      accessibilityLabel: '',
      isLottie: false,
      mimetype: 'image/webp',
    })),
    ...up,
    mediaKeyTimestamp: Math.floor(Date.now() / 1000),
    trayIconFileName,
    stickerPackSize: zip.length,
    stickerPackOrigin: format.origin ?? ORIGIN.USER_CREATED,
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
        imageDataHash: sha256(thumb).toString('base64'),
      });
    } catch (e) {
      logger?.warn?.({ err: e.message }, 'sticker pack thumbnail upload failed');
    }
  }
  made.set(packId, { wrap: audio.size ? format.wrap : 0, audio });
  if (made.size > 500) made.delete(made.keys().next().value);
  return proto.Message.StickerPackMessage.fromObject(msg);
}

/** يبعت باكدج جاهز (نفس الباكدج ينفع يتبعت لكذا حد من غير ما يترفع تاني) */
export async function sendStickerPack(sock, jid, stickerPackMessage) {
  const m = generateWAMessageFromContent(jid, { stickerPackMessage }, { userJid: sock.user?.id });
  await sock.relayMessage(jid, m.message, { messageId: m.key.id });
  return m;
}

// ------------------------------------------------------------------ قراية باكدج حد بعته
/** الباكدج ده معمول إزاي: { wrap, fields, stickers: [{ fileName, mimetype, fields, audio? }] } */
export function describePack(stickerPackMessage) {
  const got = received.get(idOf(stickerPackMessage));
  if (!got) return null;
  const top = fieldsOf(got.bytes);
  const text = (list, no) => list.find((f) => f.no === no)?.bytes.toString();
  const numbers = (list) => [...new Set(list.map((f) => f.no))];
  return {
    wrap: got.wrap,
    fields: numbers(top),
    stickers: top.filter((f) => f.no === 4).map((f) => {
      const s = fieldsOf(f.bytes);
      const sound = s.find((x) => x.no === 8);
      const a = sound && fieldsOf(sound.bytes);
      return {
        fileName: text(s, 1),
        mimetype: text(s, 6),
        fields: numbers(s),
        ...(a && {
          audio: { fileName: text(a, 1), mimetype: text(a, 3), waveform: a.find((x) => x.no === 4)?.bytes.length || 0, fields: numbers(a) },
        }),
      };
    }),
  };
}

/** بيانات الباكدج زي ما وصلت بالظبط (base64)، بتتحفظ للتصليح بس */
export const rawPack = (stickerPackMessage) => received.get(idOf(stickerPackMessage))?.bytes.toString('base64');

/** الطريقة اللي الصوت متحط بيها في باكدج وصلنا، علشان نعمل زيها. null لو من غير صوت أو صوته مش ogg */
export function formatOf(info, origin) {
  const s = info?.stickers.find((x) => x.audio?.fileName);
  if (!s || !/ogg|opus/i.test(s.audio.mimetype || '')) return null;
  const [, base, ext] = s.audio.fileName.match(/^(.*)\.([^.]+)$/) || [];
  if (!ext) return null;
  const naming = s.fileName?.replace(/\.[^.]+$/, '') === base ? 'same' : 'sha';
  return { wrap: info.wrap, naming, ext, mime: s.audio.mimetype, origin: origin ?? null };
}
