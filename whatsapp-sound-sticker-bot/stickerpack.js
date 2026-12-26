// باكدج ستيكرات واتساب: رسالة واحدة فيها كل الستيكرات بأصواتها، واللي بيستلمها بيضيفهم مرة واحدة.
//
// الباكدج = ملف zip متشفّر جواه الستيكرات (webp) وأصواتها (ogg) وأيقونة، ومعاه رسالة بتوصفه
// (StickerPackMessage، حقل 86). Baileys 7.0.1 بيعرف الرسالة دي بس ما بيعرفش يعملها، وناقصه 3 حاجات:
//   - صوت كل ستيكر: Sticker.audio (حقل 8) = { fileName: 1, fileSha256: 2, mimetype: 3, waveform: 4 }
//   - الباكدج اللي فيه صوت بيتلف جوه audioStickerPackMessage (حقل 142)، زي ما ستيكر الصوت لوحده بيتلف
//     جوه حقل 134. من غير اللفة دي الباكدج بيوصل بس الموبايل ما بياخدش الصوت.
//   - mediatype="sticker_pack" على الرسالة نفسها، وده بيضيفه patch-baileys.js مع npm install
// أول اتنين بنكتبهم هنا بإيدينا. الشكل ده منقول من باكدج صوت حقيقي واتساب نفسه اللي عامله (أسماء
// الملفات والخانات اللي موجودة واللي مش موجودة)، ومش متوثّق رسمي، فممكن واتساب يغيّره في أي وقت.
import {
  MEDIA_HKDF_KEY_MAPPING,
  MEDIA_PATH_MAP,
  generateWAMessageFromContent,
  getMediaKeys,
  proto,
} from '@whiskeysockets/baileys';
import { createCipheriv, createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, inflateRawSync } from 'node:zlib';
import {
  AUDIO_MIME, addExif, centred, copyOgg, cutOgg, field, fieldsOf, firstFrames, lighter, oggInfo, readExif, stillToAnimated,
  webpInfo,
} from './soundsticker.js';

// حدود واتساب للباكدج، من صفحة المساعدة بتاعته (الآيفون ما بيفتحش باكدج بره الحدود دي):
// من 3 لـ 30 ستيكر، كلهم متحركين أو كلهم ثابتين، ومقاسهم 512×512، والحركة أقصاها 10 ثواني
export const PACK_MIN = 3; // لو هم ستيكرين بس، واحد منهم بيتكرر
export const PACK_MAX = 30;
export const PACK_MAX_BYTES = 9 * 1024 * 1024; // أكبر من كده بيتقسم باكدجين
const SIZE = 512;
const MAX_MS = 10_000;
const ANIM_MAX_BYTES = 500 * 1024;
const STILL_MAX_BYTES = 100 * 1024;
const SOUND_MAX_BYTES = 1000 * 1000;
// واتساب بياخد في الباكدج صوت لحد 30 ثانية، والأطول من كده الستيكر بيفتح من غير صوته.
// (الستيكر لوحده بيشتغل صوته كله عادي)
const SOUND_MAX_SECONDS = 29.5;
const LABEL_ROOM = 1024; // مكان الاسم والرقم اللي بيتكتبوا جوه ملف الستيكر
const WRAP = 142;

// أسماء الملفات جوه الباكدج زي ما واتساب بيسمّيها بالظبط
const soundName = (ogg) => `${sha256(ogg).toString('hex')}.opus`;
const stickerName = () => `${randomUUID()}${randomUUID().slice(8)}.webp`;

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

/** الملفات اللي جوه zip بترتيبها: Map(الاسم -> { data, method, flags }) */
export function unzip(zip) {
  const files = new Map();
  const end = zip.lastIndexOf('PK\x05\x06');
  if (end < 0) throw new Error('not a zip');
  let at = zip.readUInt32LE(end + 16);
  for (let n = zip.readUInt16LE(end + 10); n > 0; n--) {
    if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error('damaged zip');
    const [flags, method] = [zip.readUInt16LE(at + 8), zip.readUInt16LE(at + 10)];
    const [size, full] = [zip.readUInt32LE(at + 20), zip.readUInt32LE(at + 24)];
    const [name, extra, comment] = [zip.readUInt16LE(at + 28), zip.readUInt16LE(at + 30), zip.readUInt16LE(at + 32)];
    const local = zip.readUInt32LE(at + 42);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const raw = zip.subarray(start, start + size);
    if (full > 20 * 1024 * 1024) throw new Error('a file in the zip is too big');
    const data = method === 8 ? inflateRawSync(raw, { maxOutputLength: Math.max(1, full) }) : raw;
    files.set(zip.subarray(at + 46, at + 46 + name).toString(), { data, method, flags });
    at += 46 + name + extra + comment;
  }
  return files;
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
      timeoutMs: 60_000, // النت واقف خالص كل الوقت ده، مش مدة الرفع كلها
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
const made = new Map(); // stickerPackId -> { wrap, audio: Map(اسم ملف الستيكر -> حقل الصوت جاهز) } أو { wrap, raw }
const received = new Map(); // بصمة ملف باكدج وصلنا -> { bytes, wrap }
let writing = null; // الباكدج اللي بيتكتب دلوقتي (الكتابة كلها بتحصل مرة واحدة من غير انتظار)

function installPatch() {
  const { Message } = proto;
  const { StickerPackMessage } = Message;

  const encodeSticker = StickerPackMessage.Sticker.encode;
  StickerPackMessage.Sticker.encode = function encode(sticker, writer) {
    const w = encodeSticker.call(this, sticker, writer);
    const audio = writing?.audio?.get(sticker?.fileName);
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
      const bytes = extra.raw || Buffer.from(StickerPackMessage.encode(pack).finish());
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
    if (f.no <= KNOWN_FIELDS || !f.bytes) continue;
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
 * نسخة من الستيكر على قد حدود الباكدج: أول 30 ثانية من الصوت الطويل، والستيكر الصغير بيتحط في نص المربع،
 * والمتحرك اللي أطول أو أتقل من اللازم بياخد أوله. الصورة والصوت نفسهم زي ما هم من غير ما يتضغطوا تاني،
 * والستيكرات اللي البوت بيعملها من فيديو أقل من 30 ثانية بترجع زي ما هي بالظبط.
 */
export function fitPack({ webp, ogg, waveform }) {
  const most = ANIM_MAX_BYTES - LABEL_ROOM;
  let picture = centred(webp, SIZE);
  if (!webpInfo(picture).animated && picture.length > STILL_MAX_BYTES - LABEL_ROOM) picture = stillToAnimated(picture);
  if (webpInfo(picture).animated) {
    if (picture.length > most) picture = lighter(picture) || picture;
    if (picture.length > most || webpInfo(picture).ms > MAX_MS) picture = firstFrames(picture, MAX_MS, most) || picture;
  }
  const sound = ogg && cutOgg(ogg, SOUND_MAX_SECONDS);
  const part = sound === ogg ? 1 : oggInfo(sound).seconds / oggInfo(ogg).seconds;
  return { webp: picture, ogg: sound, waveform: waveform?.map((_, i) => waveform[Math.floor(i * part)]) };
}

/** ليه الستيكر ده ما ينفعش يدخل باكدج: null = ينفع */
export function packProblem({ webp, ogg }) {
  const w = webpInfo(webp);
  if (w.width !== SIZE || w.height !== SIZE) return 'size';
  if (webp.length > (w.animated ? ANIM_MAX_BYTES : STILL_MAX_BYTES) || ogg?.length > SOUND_MAX_BYTES) return 'heavy';
  if (w.ms > MAX_MS) return 'slow';
  return ogg && !(oggInfo(ogg)?.seconds <= SOUND_MAX_SECONDS) ? 'long' : null;
}

/**
 * يعمل باكدج ويرفعه (من غير ما يبعته).
 * stickers: [{ webp, animated, emojis, ogg?, waveform? }] كلهم متحركين أو كلهم ثابتين، وكل واحد ليه إيموجي
 * على الأقل، وإلا الموبايل ممكن ما يعرضش الباكدج. لو أقل من PACK_MIN بنكرر منهم لحد ما يكملوا.
 */
export async function makeStickerPack(sock, { name, stickers, logger }) {
  if (!stickers.length || stickers.length > PACK_MAX) {
    throw new Error(`a pack takes up to ${PACK_MAX} stickers, not ${stickers.length}`);
  }
  const all = Array.from({ length: Math.max(PACK_MIN, stickers.length) }, (_, i) => stickers[i % stickers.length]);
  const packId = randomUUID();
  const { tray, trayExt, thumb } = await coverImages(stickers[0].webp);
  const trayIconFileName = `${packId}.${trayExt}`;
  const images = [];
  const sounds = [];
  const audio = new Map();
  const list = all.map((s) => {
    const fileName = stickerName();
    // كل ستيكر بياخد علامة جديدة جوه ملفه، علشان الموبايل ما يفتكرهوش ستيكر قديم عنده من غير صوت
    const about = { ...readExif(s.webp), 'sticker-copy-id': randomUUID() };
    if (s.ogg?.length) {
      let { ogg } = s;
      if (sounds.some((x) => x.name === soundName(ogg))) {
        // ستيكرين بنفس الصوت: كل واحد لازم يبقى ليه ملف صوت لوحده
        ogg = copyOgg(ogg);
        about['source-sound-sha256'] ??= about['sound-sha256'];
        about['sound-sha256'] = sha256(ogg).toString('base64');
      }
      const sound = soundName(ogg);
      sounds.push({ name: sound, data: ogg });
      audio.set(fileName, Buffer.concat([
        field(1, Buffer.from(sound)),
        field(2, sha256(ogg)),
        field(3, Buffer.from(AUDIO_MIME)),
        ...(s.waveform?.length ? [field(4, s.waveform)] : []),
      ]));
    }
    images.push({ name: fileName, data: addExif(s.webp, about) });
    return { fileName, isAnimated: Boolean(s.animated), emojis: s.emojis, isLottie: false, mimetype: 'image/webp' };
  });
  const zip = makeZip([...images, ...sounds, { name: trayIconFileName, data: tray }]);
  const mediaKey = randomBytes(32);
  const [up, small] = await Promise.all([
    upload(sock, zip, 'sticker-pack', mediaKey),
    thumb && upload(sock, thumb, 'thumbnail-sticker-pack', mediaKey).catch((e) => {
      logger?.warn?.({ err: e.message }, 'sticker pack thumbnail upload failed');
      return null;
    }),
  ]);
  made.set(packId, { wrap: audio.size ? WRAP : 0, audio });
  if (made.size > 500) made.delete(made.keys().next().value);
  return proto.Message.StickerPackMessage.fromObject({
    stickerPackId: packId,
    name,
    stickers: list,
    ...up,
    mediaKeyTimestamp: Math.floor(Date.now() / 1000),
    trayIconFileName,
    ...(small && {
      thumbnailDirectPath: small.directPath,
      thumbnailSha256: small.fileSha256,
      thumbnailEncSha256: small.fileEncSha256,
      thumbnailHeight: THUMB,
      thumbnailWidth: THUMB,
      imageDataHash: sha256(thumb).toString('base64'),
    }),
    stickerPackSize: zip.length,
    stickerPackOrigin: proto.Message.StickerPackMessage.StickerPackOrigin.USER_CREATED,
  });
}

/** باكدج وصلنا قبل كده، يتبعت تاني بنفس بياناته بالظبط من غير أي تغيير (لتجربة /packtest) */
export function samePack({ raw, wrap }) {
  const pack = proto.Message.StickerPackMessage.decode(raw);
  made.set(pack.stickerPackId, { wrap, raw });
  return pack;
}

/** يبعت باكدج جاهز (نفس الباكدج ينفع يتبعت لكذا حد من غير ما يترفع تاني) */
export async function sendStickerPack(sock, jid, stickerPackMessage) {
  const m = generateWAMessageFromContent(jid, { stickerPackMessage }, { userJid: sock.user?.id });
  await sock.relayMessage(jid, m.message, { messageId: m.key.id });
  return m;
}

// ------------------------------------------------------------------ قراية باكدج حد بعته
/** بيانات الباكدج زي ما وصلت بالظبط: { raw, wrap }، أو null */
export function rawPack(stickerPackMessage) {
  const got = received.get(idOf(stickerPackMessage));
  return got ? { raw: got.bytes, wrap: got.wrap } : null;
}

const text = (list, no) => list.find((f) => f.no === no)?.bytes?.toString();

/** ستيكرات الباكدج بملفاتها: [{ webp, ogg?, waveform?, emojis, animated, soundFile?, mimetype? }] */
export function openPack(raw, zip) {
  const files = unzip(zip);
  return fieldsOf(raw).filter((f) => f.no === 4).map((f) => {
    const s = fieldsOf(f.bytes);
    const a = fieldsOf(s.find((x) => x.no === 8)?.bytes);
    const webp = files.get(text(s, 1))?.data;
    if (!webp) throw new Error('a sticker is missing from the zip');
    return {
      webp,
      animated: webpInfo(webp).animated,
      emojis: s.filter((x) => x.no === 3).map((x) => x.bytes.toString()),
      ...(a.length && {
        soundFile: text(a, 1),
        mimetype: text(a, 3),
        ogg: files.get(text(a, 1))?.data,
        waveform: a.find((x) => x.no === 4)?.bytes,
      }),
    };
  });
}

/** الباكدج ده صوته متحط بنفس الطريقة اللي بنعمل بيها باكدجاتنا؟ */
export const sameAsOurs = ({ wrap }, stickers) =>
  wrap === WRAP && stickers.every((s) => !s.soundFile || (s.ogg && s.mimetype === AUDIO_MIME && s.soundFile === soundName(s.ogg)));

const kb = (buf) => Math.round(buf.length / 1024);
/** «100f/10000ms/380K+10.0s/53K»: فريمات الستيكر ومدته وحجمه، وصوته */
export function sizesOf({ webp, ogg }) {
  const { frames, ms } = webpInfo(webp);
  return `${frames}f/${ms}ms/${kb(webp)}K${ogg ? `+${oggInfo(ogg)?.seconds.toFixed(1)}s/${kb(ogg)}K` : ''}`;
}
/** وصف مختصر لتركيب الباكدج من غير روابط ولا مفاتيح، علشان نقارن بيه باكدجين */
export function describePack({ raw, wrap }, zip) {
  const top = fieldsOf(raw);
  const files = unzip(zip);
  const numbers = (list) => Object.fromEntries(list.filter((f) => f.value !== undefined).map((f) => [f.no, f.value]));
  const texts = (list) => [...new Set(list.filter((f) => f.bytes).map((f) => f.no))].join();
  const shape = (name = '') => name.replace(/[0-9a-f]{64}/, '<hex64>').replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, '<uuid>');
  const seen = new Map(); // الستيكرات اللي زي بعض بتتكتب مرة واحدة وجنبها عددهم
  for (const [i, s] of openPack(raw, zip).entries()) {
    const p = fieldsOf(top.filter((f) => f.no === 4)[i].bytes);
    const w = webpInfo(s.webp);
    const o = s.ogg && oggInfo(s.ogg);
    const line = JSON.stringify({
      f: texts(p),
      n: numbers(p),
      name: shape(text(p, 1)),
      webp: `${w.width}x${w.height} ${w.animated ? 'anim' : 'still'}`,
      ...(s.soundFile && {
        audio: `${shape(s.soundFile)} ${s.mimetype} wave${s.waveform?.length || 0} ${o ? `ch${o.channels}` : 'no file'}${s.ogg && s.soundFile === soundName(s.ogg) ? ' sha' : ''}`,
      }),
    });
    seen.set(line, [...(seen.get(line) || []), sizesOf(s)]);
  }
  return {
    wrap,
    f: texts(top),
    n: numbers(top),
    id: shape(text(top, 1)),
    tray: shape(text(top, 14)),
    zip: `${[...files.keys()].map((x) => x.split('.').pop()).join().replace(/(\w+)(,\1)+/g, (m, x) => `${x}*${m.split(',').length}`)} ${kb(zip)}K`,
    how: [...new Set([...files.values()].map((x) => `${x.method}/${x.flags}`))].join(),
    trayK: kb(files.get(text(top, 14))?.data || ''),
    stickers: [...seen].map(([line, sizes]) => ({ ...JSON.parse(line), count: sizes.length, sizes: sizes.slice(0, 5) })),
  };
}
