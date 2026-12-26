// بوت واتساب بيحوّل الفيديو لستيكر صوت ويعمل معرض للستيكرات.
// شغّال بطريقة Baileys (زي واتساب ويب): بتربط رقم البوت كجهاز مرتبط.

import makeWASocket, {
  Browsers,
  DisconnectReason,
  decryptPollVote,
  downloadContentFromMessage,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  generateWAMessageFromContent,
  isJidBroadcast,
  isJidGroup,
  isJidNewsletter,
  isLidUser,
  isPnUser,
  jidNormalizedUser,
  normalizeMessageContent,
  prepareWAMessageMedia,
  useMultiFileAuthState,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import QRCode from 'qrcode';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DB, MISC_ID, plain } from './db.js';
import { ALL_PACKS, B, STICKER_LABEL, T, fill } from './texts.js';
import {
  addExif, buildSoundSticker, checkFfmpeg, importSound, isSilent, labelSticker, lighter, makeStillWebp, oggInfo, pictureId, probe,
  readExif, sendSoundSticker, soundOf, stillToAnimated, videoPicture, videoSound, webpInfo,
} from './soundsticker.js';
import {
  PACK_MAX, PACK_MAX_BYTES, PACK_MIN, describePack, fitPack, makeStickerPack, openPack, packProblem, packSupported,
  rawPack, sameAsOurs, samePack, sendStickerPack, sizesOf,
} from './stickerpack.js';

// ======================= الإعدادات =======================
const VERSION = '31'; // بيظهر أول ما البوت يشتغل، علشان تتأكد إنك مشغّل آخر نسخة
const BOT_NAME = process.env.BOT_NAME || 'ستيكر صوت';
// الاسم الثابت اللي بيظهر تحت الستيكر في واتساب: «الاسم • اسم الباكج»
// بيتكتب في texts.js، ومحدش يقدر يغيّره غير الأدمن بأمر /stickername
const stickerName = () => db.setting('label', STICKER_LABEL);
// أطول مدة للستيكر (الصوت): دقيقة. الصورة المتحركة بتاخد لحد ANIM_SECONDS وبتتكرر مع الصوت
const MAX_SECONDS = Math.min(60, Math.max(1, Number(process.env.STICKER_SECONDS) || 60));
const MAX_VIDEOS = 20; // أقصى عدد فيديوهات تتبعت مرة واحدة
const MAX_MB = Number(process.env.MAX_MB) || 64;
// رقم الأدمن ممكن يتكتب بأي شكل: 01012345678 (محلي بصفر) أو +20 101 234 5678 أو 0020101... أو lid
function normalizeAdmin(raw) {
  let d = String(raw).replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  else if (/^0\d{9,10}$/.test(d)) d = `20${d.slice(1)}`; // رقم مصري محلي بصفر في الأول
  return d;
}
const ADMINS = (process.env.ADMIN_NUMBERS || '').split(/[,،;\s]+/).map(normalizeAdmin).filter(Boolean);
// نفس الرقم حتى لو واحد فيهم من غير كود الدولة (بنقارن آخر 9 أرقام)
const samePhone = (a, b) => Boolean(a && b && (a === b || (a.length >= 9 && b.length >= 9 && a.slice(-9) === b.slice(-9))));
const PAIR_NUMBER = (process.env.PAIR_NUMBER || '').replace(/\D/g, '');
const DATA_DIR = process.env.DATA_DIR || './data';
const AUTH_DIR = process.env.AUTH_DIR || './auth';
const PAGE = 5; // كام ستيكر في المرة الواحدة في قوايم الأدمن
const GALLERY_PAGE = 20; // كام ستيكر يتبعت للأدمن في المرة لما الستيكرات بتتبعت واحد واحد
const PACKS_PAGE = 60; // ولما بتتبعت باكدجات
const COUNT_STEPS = [5, 10, 15, 20, 25, 30, 40, 50]; // الناس بتختار عايزة كام ستيكر من دول
const VOICE_MAX = 60; // أطول فويس يتحط على صورة (ثانية)
const PER_LIST = 7; // كام اختيار في القائمة الواحدة (+ السابق والتالي والرجوع = 10)
const MAX_BATCH = 20; // أقصى عدد فيديوهات أو ستيكرات تتبعت مرة واحدة قبل ما يختار الباكج
// بعد آخر ستيكر أو فيديو بيستنى كده قبل ما يسأل عن الباكج (علشان لو بيبعت كذا واحد ورا بعض)
const ASK_WAIT_MS = Number(process.env.ASK_WAIT_MS) || 5000;
const OFFLINE_HOURS = 24; // الرسايل اللي وصلت والبوت مقفول، بيرد عليها لما يشتغل لو عمرها أقل من كده

const db = new DB(DATA_DIR);
const TMP = join(DATA_DIR, 'tmp');
rmSync(TMP, { recursive: true, force: true });
mkdirSync(TMP, { recursive: true });

const logger = pino({ level: process.env.LOG_LEVEL || 'error' });
let sock;

// شكل الاختيارات:
//   poll    = تصويت: تدوس على الاختيار والبوت يكمّل (بيظهر على كل الموبايلات)
//   buttons = أزرار (مش رسمية، ممكن ما تظهرش على بعض الموبايلات)
//   list    = قائمة (مش رسمية برضه)
//   off     = أرقام
const MODES = ['poll', 'buttons', 'list', 'off'];
const MODE_ALIASES = { on: 'buttons', bot: 'buttons', biz: 'buttons', 1: 'buttons', 2: 'list', 3: 'poll', 0: 'off' };
const MODE_NAMES = { poll: 'تصويت', buttons: 'أزرار', list: 'قائمة', off: 'أرقام' };
const toMode = (m) => {
  const v = String(m || '').toLowerCase();
  return MODES.includes(v) ? v : MODE_ALIASES[v];
};
const buttonsMode = () => toMode(db.setting('buttons')) || toMode(process.env.BUTTONS) || 'poll';

// ======================= أدوات =======================
const menus = new Map(); // jid -> { options: [{id, title}], numbered: الاختيارات ظهرتله بأرقام }
const pendings = new Map(); // jid -> { items } الفيديوهات والستيكرات اللي مستنية يختارلها باكج
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let chain = Promise.resolve(); // تحويل فيديو واحد في المرة علشان الجهاز ما يتقلش
const enqueue = (fn) => {
  const p = chain.then(fn, fn);
  chain = p.catch(() => {});
  return p;
};

// رسايل كل شخص بتتنفّذ بالترتيب واحدة ورا التانية، فلو بعت كذا فيديو أو ستيكر مرة واحدة كلهم بيتاخدوا
const queues = new Map(); // jid -> { tail, waiting, media }
function inOrder(jid, isMedia, fn) {
  const q = queues.get(jid) || { tail: Promise.resolve(), waiting: 0, media: 0 };
  if (q.waiting >= 40) return; // حد بيبعت رسايل كتير أوي ورا بعض
  q.waiting++;
  if (isMedia) q.media++;
  queues.set(jid, q);
  q.tail = q.tail
    .then(() => {
      if (isMedia) q.media--;
      return fn();
    })
    .catch((e) => console.error('❌ error:', e))
    .finally(() => {
      if (--q.waiting === 0 && queues.get(jid) === q) queues.delete(jid);
    });
}
// لسه فيه فيديوهات أو ستيكرات تانية من نفس الشخص في السكة؟
const moreMediaComing = (jid) => (queues.get(jid)?.media || 0) > 0;

const sha256 = (buf) => createHash('sha256').update(buf).digest('base64');

// آخر الرسايل اللي البوت بعتها، علشان لو موبايل حد طلب الرسالة تاني تتبعتله
const sent = new Map();
function keep(m) {
  if (!m?.key?.id || !m.message) return;
  sent.set(m.key.id, m.message);
  if (sent.size > 1000) sent.delete(sent.keys().next().value);
}

const say = async (jid, text) => {
  const m = await sock.sendMessage(jid, { text });
  keep(m);
  return m;
};

function toAsciiDigits(s) {
  return s.replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[۰-۹]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d));
}

const pnCache = new Map(); // lid -> phone number
const pnMiss = new Map(); // lid -> آخر مرة دوّرنا وما لقيناش
async function phoneForLid(lidJid) {
  const lid = jidNormalizedUser(lidJid);
  if (pnCache.has(lid)) return pnCache.get(lid);
  if (Date.now() - (pnMiss.get(lid) || 0) < 60 * 1000) return null;
  let pn = null;
  try {
    const found = await Promise.race([
      sock.signalRepository?.lidMapping?.getPNForLID(lid),
      sleep(3000).then(() => null),
    ]);
    pn = found ? jidNormalizedUser(found).split('@')[0] : null;
  } catch { /* مش لازم */ }
  if (pn) pnCache.set(lid, pn);
  else pnMiss.set(lid, Date.now());
  return pn;
}

async function identify(msg) {
  const jid = msg.key.remoteJid;
  const alt = msg.key.remoteJidAlt;
  const digits = (j) => (j ? jidNormalizedUser(j).split('@')[0] : null);
  const lidJid = [jid, alt].find((j) => isLidUser(j));
  const number = digits([jid, alt].find((j) => isPnUser(j))) || (lidJid ? await phoneForLid(lidJid) : null);
  const lid = digits(lidJid);
  return {
    jid,
    number,
    lid,
    owner: number || `lid:${lid}`,
    name: (msg.pushName || '').trim() || 'صديقي',
    admin: ADMINS.some((a) => a === lid || samePhone(a, number)),
  };
}

// الستيكر ده بتاع الشخص ده؟ (بنقارن بالرقم أو بالـ lid)
function isOwner(s, who) {
  return s.owner === who.owner
    || (who.number && (s.owner === who.number || s.ownerNumber === who.number))
    || (who.lid && (s.owner === `lid:${who.lid}` || s.ownerLid === who.lid));
}

const lidOf = (s) => s.ownerLid || (s.owner?.startsWith('lid:') ? s.owner.slice(4) : null);

// رقم صاحب الستيكر، أو null لو واتساب مخبّيه
function ownerPhone(s) {
  const lid = lidOf(s);
  if (s.ownerNumber && s.ownerNumber !== lid) return s.ownerNumber; // النسخ القديمة كانت بتحط الـ lid مكان الرقم
  if (s.owner && !s.owner.startsWith('lid:')) return s.owner;
  return (lid && pnCache.get(`${lid}@lid`)) || null;
}

// قبل ما نعرض ستيكرات للأدمن: نشوف لو واتساب عرّفنا أرقام الناس المخفية
async function resolvePhones(list) {
  const lids = new Set(list.filter((s) => !ownerPhone(s) && lidOf(s)).map(lidOf));
  await Promise.all([...lids].map((lid) => phoneForLid(`${lid}@lid`)));
}

// الستيكرات اللي الأدمن عاملها: واتساب بيخبّي رقمه عن البوت، فبنكتب إنه هو
const byAdmin = (s) => ADMINS.includes(lidOf(s)) || ADMINS.some((a) => samePhone(a, ownerPhone(s) || ''));
const creatorLine = (s) => `👤 ${s.ownerName} · ${ownerPhone(s) ? `📞 +${ownerPhone(s)}` : byAdmin(s) ? B.you : B.hidden}${ownerPhone(s) && byAdmin(s) ? ` · ${B.you}` : ''}`;
const dateOf = (s) => new Date(s.created).toLocaleDateString('en-GB', { day: 'numeric', month: 'numeric' });

// "0:05-0:10" -> { start: 5, duration: 5 }   (الكلام التاني مع الفيديو بيتجاهل: اسم الستيكر ثابت)
function parseCaption(caption = '', max = MAX_SECONDS) {
  const c = toAsciiDigits(caption);
  const toSec = (x) => x.split(':').reduce((acc, part) => acc * 60 + Number(part), 0);
  const m = c.match(/(\d+(?::\d{1,2})?(?:\.\d+)?)\s*[-–—]\s*(\d+(?::\d{1,2})?(?:\.\d+)?)/);
  let start = 0;
  let duration = max;
  if (m) {
    start = toSec(m[1]);
    const end = toSec(m[2]);
    if (end > start) duration = Math.min(max, end - start);
  }
  return { start, duration };
}

// كتب «صوت» تحت الفيديو: عايز صوته بس، علشان يتحط على صورة.
// العادي: الكلام كله «صوت» أو «الصوت بس» (ومعاها الوقت لو عايز). loose (فيه صورة مستنية صوت): كفاية الكلمة تكون في جملة قصيرة
const SOUND_WORD = /^(?:[بول]?(?:ال)?(?:صوت(?:ه|و|ها)?|فويس|[اأ]وديو)|sound|audio|voice)$/i;
function wantsSound(caption, loose = false) {
  const words = String(caption)
    .replace(/[\u064B-\u0652\u0640]/g, '') // التشكيل والتطويل
    .replace(/[^\p{L}]+/gu, ' ')
    .trim()
    .split(' ');
  if (loose) return words.length <= 5 && words.some((w) => SOUND_WORD.test(w));
  return SOUND_WORD.test(words[0]) && words.slice(1).every((w) => /^(?:بس|فقط|only)$/i.test(w));
}

function dropPending(jid) {
  clearTimeout(askTimers.get(jid));
  askTimers.delete(jid);
  for (const it of pendings.get(jid)?.items || []) {
    for (const f of [it.path, it.webp, it.ogg]) if (f) rmSync(f, { force: true });
  }
  pendings.delete(jid);
}

// كل حاجة بتوصل بتاخد رقم (1، 2، 3...) والبوت بيرد عليها بيه، علشان بعدين يقول أنهي أرقام تتحط في أنهي باكج
async function addPending(who, item, msg) {
  const jid = who.jid;
  // حاجات قديمة ما اختارلهاش باكج (من أكتر من 10 دقايق) ما تتنشرش مع الجديدة
  if (Date.now() - (pendings.get(jid)?.at || 0) > 10 * 60 * 1000) dropPending(jid);
  const p = pendings.get(jid) || { items: [], next: 1 };
  item.no = p.next++;
  item.msg = msg || null;
  p.items.push(item);
  p.at = Date.now();
  pendings.set(jid, p);
  if (!isMade(item)) return; // ستيكرات معمولة Forward: من غير رد على كل واحد، وبتتنشر كلها مع بعض
  const icon = item.kind === 'video' ? '🎬' : item.imported ? '🔊' : '🖼';
  await replyOn(jid, msg, fill(T.gotNo, { n: item.no, icon }));
}
// رسالة Reply على رسالة هو بعتها (ولو ما نفعتش تتبعت عادي)
async function replyOn(jid, msg, text) {
  try {
    keep(await sock.sendMessage(jid, { text }, msg ? { quoted: msg } : {}));
  } catch {
    await say(jid, text);
  }
}
// اللي البوت هيعمله (فيديو أو صورة + فويس) بياخد رقم يتختار بيه
const isMade = (it) => it.kind === 'video' || Boolean(it.fresh);
const pendingNums = (jid) => (pendings.get(jid)?.items || []).filter(isMade).map((it) => it.no);
const numList = (nums) => nums.join('، ');

const pendingCount = (jid) => pendings.get(jid)?.items.length || 0;

// بعت أكتر من MAX_BATCH مرة واحدة: نقوله مرة واحدة بس
async function tooMany(who) {
  const p = pendings.get(who.jid);
  if (p && !p.warned) {
    p.warned = true;
    await say(who.jid, fill(T.tooMany, { n: MAX_BATCH }));
  }
  return askPack(who);
}

// ======================= القوائم والأزرار =======================
// العقد اللي واتساب محتاجها علشان يعرض الأزرار والقوائم
const BIZ_NODE = {
  tag: 'biz',
  attrs: {},
  content: [{
    tag: 'interactive',
    attrs: { type: 'native_flow', v: '1' },
    content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }],
  }],
};
const BOT_NODE = { tag: 'bot', attrs: { biz_bot: '1' } };
const LIST_NODE = { tag: 'biz', attrs: {}, content: [{ tag: 'list', attrs: { type: 'product_list', v: '2' } }] };

// التصويتات اللي البوت بعتها، علشان يفهم الناس اختارت إيه (بتتحفظ في data/polls.json)
const POLLS_FILE = join(DATA_DIR, 'polls.json');
const polls = existsSync(POLLS_FILE) ? JSON.parse(readFileSync(POLLS_FILE, 'utf8')) : {};
function savePoll(id, secret, options) {
  polls[id] = { s: Buffer.from(secret).toString('base64'), o: options, t: Date.now() };
  const ids = Object.keys(polls);
  if (ids.length > 500) {
    ids.sort((a, b) => polls[a].t - polls[b].t).slice(0, ids.length - 500).forEach((k) => delete polls[k]);
  }
  writeFileSync(`${POLLS_FILE}.tmp`, JSON.stringify(polls));
  renameSync(`${POLLS_FILE}.tmp`, POLLS_FILE);
}

const optionLabel = (o) => (o.desc ? `${o.title} · ${o.desc}` : o.title).slice(0, 100);
const noMarkdown = (t) => t.replace(/[*_~]/g, '');

// الرسالة اللي بتتبعت دلوقتي تتعمل Reply على رسالة معينة (بنستخدمها في سؤال الباكج لكل فيديو)
let quoteMsg = null;
const quoteOpts = () => (quoteMsg ? { quoted: quoteMsg } : {});

async function sendText(who, body, options) {
  menus.set(who.jid, { options, numbered: true });
  const lines = options.map((o, i) => `*${i + 1}.* ${o.title}${o.desc ? ` (${o.desc})` : ''}`);
  const text = `${body ? `${body}\n\n` : ''}${lines.join('\n')}\n\n🔢 ابعت رقم الاختيار`;
  if (!quoteMsg) return say(who.jid, text);
  const m = await sock.sendMessage(who.jid, { text }, quoteOpts());
  keep(m);
  return m;
}

async function sendPoll(who, body, options) {
  // الكلام بيبقى هو التصويت نفسه، فالرسالة والاختيارات بيبقوا رسالة واحدة.
  // لو الكلام طويل أوي على التصويت (أكتر من 255 حرف)، بيتبعت لوحده الأول
  let name = noMarkdown(body);
  if (name.length > 255) {
    await say(who.jid, body);
    name = B.pollQuestion;
  }
  let values = options.map(optionLabel);
  if (values.length === 1) values.push(B.pollFiller); // التصويت لازم يبقى فيه اختيارين على الأقل
  const m = await sock.sendMessage(who.jid, { poll: { name, values, selectableCount: 1 } }, quoteOpts());
  keep(m);
  const secret = m?.message?.messageContextInfo?.messageSecret;
  if (secret) savePoll(m.key.id, secret, options.map((o) => [o.id, optionLabel(o)]));
  return m;
}

async function sendList(who, body, options) {
  const content = {
    listMessage: {
      description: body,
      buttonText: B.openList,
      listType: 1, // SINGLE_SELECT
      sections: [{ title: '', rows: options.map((o) => ({ title: o.title, description: o.desc || '', rowId: o.id })) }],
    },
  };
  const m = generateWAMessageFromContent(who.jid, content, { userJid: sock.user?.id, ...quoteOpts() });
  await sock.relayMessage(who.jid, m.message, { messageId: m.key.id, additionalNodes: [LIST_NODE] });
  keep(m);
  return m;
}

async function sendButtons(who, body, options) {
  const buttons = options.map((o) => ({
    name: 'quick_reply',
    buttonParamsJson: JSON.stringify({ display_text: o.title, id: o.id }),
  }));
  const content = {
    viewOnceMessage: {
      message: {
        messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 },
        interactiveMessage: { body: { text: body }, nativeFlowMessage: { messageVersion: 1, buttons } },
      },
    },
  };
  const m = generateWAMessageFromContent(who.jid, content, { userJid: sock.user?.id, ...quoteOpts() });
  await sock.relayMessage(who.jid, m.message, { messageId: m.key.id, additionalNodes: [BIZ_NODE, BOT_NODE] });
  keep(m);
  return m;
}

/**
 * يبعت رسالة ومعاها اختيارات بالشكل اللي الأدمن مختاره (تصويت، أزرار، قائمة، أرقام).
 * options: [{ id, title, desc? }]
 */
async function menu(who, body, options, { mode = buttonsMode() } = {}) {
  await clearMenu(who.jid);
  menus.set(who.jid, { options });
  let m;
  if (mode === 'poll') m = await sendPoll(who, body, options);
  else if (mode === 'list') m = await sendList(who, body, options);
  else if (mode === 'buttons') m = options.length <= 3 ? await sendButtons(who, body, options) : await sendList(who, body, options);
  else m = await sendText(who, body, options);
  if (m?.key?.id) menuMsgs.set(who.jid, m.key);
}

// البوت ما بيمسحش أي رسالة. لو الأدمن عايز الاختيارات القديمة تتمسح: /clean on
const menuMsgs = new Map(); // jid -> key بتاع آخر رسالة فيها اختيارات
const cleanOn = () => db.setting('cleanMenus', false);
async function clearMenu(jid) {
  const key = menuMsgs.get(jid);
  menuMsgs.delete(jid);
  if (!key || !cleanOn()) return;
  try {
    await sock.sendMessage(jid, { delete: { ...key, remoteJid: jid, fromMe: true } });
  } catch (e) {
    console.error('⚠️ ما قدرتش أمسح الاختيارات القديمة:', e.message);
  }
}
// رسالة بتطلب منه يبعت حاجة (فيديو أو ستيكرات): من غير اختيارات تحتها
async function ask(who, body) {
  await clearMenu(who.jid);
  menus.delete(who.jid);
  await say(who.jid, body);
}

// قائمة طويلة مقسومة صفحات: items + السابق/التالي + extra
function paged(items, page, navId, extra) {
  const per = buttonsMode() === 'off' ? 1000 : PER_LIST;
  const pages = Math.max(1, Math.ceil(items.length / per));
  const p = Math.min(Math.max(0, page), pages - 1);
  const opts = items.slice(p * per, p * per + per);
  if (p > 0) opts.push({ id: `${navId}:${p - 1}`, title: B.prev });
  if (p < pages - 1) opts.push({ id: `${navId}:${p + 1}`, title: B.next });
  return [...opts, ...extra];
}

// لما حد يدوس على زرار أو يختار من قائمة
function tappedChoice(content) {
  const t = content.templateButtonReplyMessage;
  if (t?.selectedId) return { id: t.selectedId, title: t.selectedDisplayText };
  const b = content.buttonsResponseMessage;
  if (b?.selectedButtonId) return { id: b.selectedButtonId, title: b.selectedDisplayText };
  const l = content.listResponseMessage;
  if (l?.singleSelectReply?.selectedRowId) return { id: l.singleSelectReply.selectedRowId, title: l.title };
  const i = content.interactiveResponseMessage;
  if (i) {
    let id;
    try {
      const p = JSON.parse(i.nativeFlowResponseMessage?.paramsJson || '{}');
      id = p.id ?? p.selected_row_id ?? p.row_id;
    } catch { /* مش JSON */ }
    if (!id) console.log('⚠️ رد زرار مش مفهوم:', JSON.stringify(i));
    return { id, title: i.body?.text };
  }
  return null;
}

// لما حد يصوّت: نفك التشفير ونعرف اختار إيه
async function votedChoice(msg, update) {
  const pollId = update.pollCreationMessageKey?.id;
  const poll = polls[pollId];
  if (!poll || !update.vote?.encPayload) return { known: false };
  const norm = (j) => (j ? jidNormalizedUser(j) : null);
  const creators = [...new Set([norm(sock.user?.id), norm(sock.user?.lid)].filter(Boolean))];
  const voters = [...new Set(
    [msg.key.participant, msg.key.participantAlt, msg.key.remoteJid, msg.key.remoteJidAlt].map(norm).filter(Boolean),
  )];
  for (const pollCreatorJid of creators) {
    for (const voterJid of voters) {
      try {
        const vote = decryptPollVote(update.vote, {
          pollCreatorJid,
          pollMsgId: pollId,
          pollEncKey: Buffer.from(poll.s, 'base64'),
          voterJid,
        });
        const picked = (vote.selectedOptions || []).map((h) => Buffer.from(h).toString('hex'));
        if (!picked.length) return { known: true, id: null }; // شال صوته
        const hit = poll.o.find(([, label]) => picked.includes(createHash('sha256').update(label).digest('hex')));
        return { known: true, id: hit?.[0] ?? null };
      } catch { /* جرّب اللي بعده */ }
    }
  }
  console.log('⚠️ تصويت مش قادر أفك تشفيره', { pollId, creators, voters });
  return { known: false };
}

// ======================= الشاشات =======================
async function showWelcome(who) {
  const options = [
    { id: 'gal', title: B.gallery },
    { id: 'new', title: B.create },
    { id: 'add', title: B.addStickers },
  ];
  if (who.admin) options.push({ id: 'adm', title: B.adminPanel });
  options.push({ id: 'end', title: B.finish });
  await menu(who, fill(T.welcome, { name: who.name, bot: BOT_NAME }), options);
}

async function showCreate(who) {
  await ask(who, fill(T.create, { max: MAX_SECONDS >= 60 ? T.aMinute : fill(T.nSeconds, { n: MAX_SECONDS }), videos: MAX_VIDEOS }));
}

async function showChoosePack(who, page = 0) {
  const items = db.packs().map((p) => ({ id: `go:${p.id}`, title: p.name }));
  const n = pendingCount(who.jid);
  const p = pendings.get(who.jid);
  const total = pendingNums(who.jid).length;
  const next = nextUnassigned(who.jid);
  // كذا فيديو: بنسأله على كل رقم لوحده (رقم 1 في أنهي باكج؟ بعدها رقم 2...)
  const body = next != null && total > 1
    ? fill(T.choosePackOne, { no: next, done: p.choices?.size || 0, total })
    : n > 1 ? fill(T.choosePackMany, { n }) : T.choosePack;
  // سؤال رقم معين: Reply على الفيديو بتاعه
  // الرسالة نص عادي Reply على الفيديو (الـ Reply على الاستطلاع نفسه ممكن ما يظهرش)، وتحتها قائمة الباكجات
  const target = next != null && total > 1 ? p.items.find((it) => it.no === next)?.msg : null;
  if (target && page === 0) {
    await replyOn(who.jid, target, body);
    return menu(who, fill(T.pickPack, { no: next, done: p.choices?.size || 0, total }), paged(items, page, 'gop', [{ id: 'cancel', title: B.cancel }]));
  }
  await menu(who, body, paged(items, page, 'gop', [{ id: 'cancel', title: B.cancel }]));
}

// بعد ما الفيديو أو الستيكر يوصل: نسأله ينشره في أنهي باكج
// (لو بعت كذا واحد ورا بعض بنسأله مرة واحدة بعد آخر واحد)
// بنستنى ASK_WAIT_MS من غير ما يوصل حاجة جديدة، وبعدين نسأل مرة واحدة
const askTimers = new Map(); // jid -> timer
function askPack(who) {
  clearTimeout(askTimers.get(who.jid));
  if (!pendingCount(who.jid)) return askTimers.delete(who.jid);
  askTimers.set(who.jid, setTimeout(() => {
    askTimers.delete(who.jid);
    inOrder(who.jid, false, () => askPackNow(who));
  }, ASK_WAIT_MS));
}
async function askPackNow(who) {
  if (!pendingCount(who.jid) || moreMediaComing(who.jid) || askTimers.has(who.jid)) return;
  if (!db.packs().length) return publish(who, MISC_ID);
  const p = pendings.get(who.jid);
  if (pendingNums(who.jid).length >= 1 && !p.asked) {
    // كذا حاجة: نستناه يقول «تمام» لما يخلص، وبعدها نسأله على الباكج
    if (!p.hinted) {
      p.hinted = true;
      // بعد ما يعدي ASK_WAIT_MS من غير حاجة جديدة: نفكّره يبعت «تمام» كـ Reply على آخر حاجة بعتها
      const last = [...p.items].reverse().find((it) => it.msg)?.msg;
      await replyOn(who.jid, last, fill(T.sayDone, { n: pendingNums(who.jid).length }));
    }
    return;
  }
  await showChoosePack(who);
}

// كتب «تمام»: نسأله على الباكج على طول
function packNow(who) {
  clearTimeout(askTimers.get(who.jid));
  askTimers.delete(who.jid);
  pendings.get(who.jid).asked = true;
  return showChoosePack(who);
}

// اختار باكج وعنده كذا حاجة: يكتب أنهي أرقام تتحط فيه
function nextUnassigned(jid) {
  const p = pendings.get(jid);
  return pendingNums(jid).find((no) => !p?.choices?.has(no)) ?? null;
}
async function choosePack(who, pid) {
  const p = pendings.get(who.jid);
  const nums = pendingNums(who.jid);
  if (!p || nums.length <= 1) return publish(who, pid);
  const no = nextUnassigned(who.jid);
  if (no != null) (p.choices ||= new Map()).set(no, pid);
  if (nextUnassigned(who.jid) != null) return showChoosePack(who);
  // كل رقم اتحدد له باكج: ننشر كل باكج بالأرقام بتاعته
  p.finalizing = true;
  const groups = new Map();
  for (const [n, id] of p.choices) groups.set(id, [...(groups.get(id) || []), n]);
  for (const [id, list] of groups) await publish(who, id, list);
}

async function showGallery(who, page = 0) {
  const all = stickersOf(who, 'all');
  if (!all.length) {
    return menu(who, T.noPacks, [{ id: 'new', title: B.create }, { id: 'home', title: B.home }]);
  }
  const count = (n) => fill(B.stickers, { n });
  const items = [
    { id: 'pk:all:0', title: ALL_PACKS, desc: count(all.length) },
    ...db.menuPacks().map((p) => ({ id: `pk:${p.id}:0`, title: p.name, desc: count(all.filter((s) => s.pack === p.id).length) })),
  ];
  await menu(who, T.gallery, paged(items, page, 'gal', [{ id: 'home', title: B.home }, { id: 'end', title: B.finish }]));
}

// src = الستيكرات منين: 'all' كل الأقسام، رقم = باكج واحد، 'panel' = «📋 كل الستيكرات» من لوحة الأدمن
const srcOf = (x) => (x === 'all' || x === 'panel' ? x : Number(x));
// ستيكرات صوتها ملف ساكت ما بيتسمعش منه حاجة (findQuiet بيدوّر عليهم أول ما البوت يشتغل)
const quiet = new Set(); // id الستيكر
const hasSound = (s) => s.sound !== false && !quiet.has(s.id);
// الناس بيوصلها الستيكرات اللي بصوت بس، والأدمن بيشوفهم كلهم
const stickersOf = (who, src) => db.stickers(typeof src === 'number' ? src : undefined).filter((s) => who.admin || hasSound(s));
const titleOf = (src) => (typeof src === 'number' ? db.packName(src) : ALL_PACKS);
const navOf = (src) => (src === 'panel'
  ? [{ id: 'adm', title: B.admBack }]
  : [{ id: 'gal', title: B.back }, { id: 'home', title: B.home }, { id: 'end', title: B.finish }]);
// كام ستيكر يوصل للأدمن في المرة
const adminPage = () => (packsOn() ? PACKS_PAGE : GALLERY_PAGE);

// حد فتح باكج: الأدمن بيوصله على طول، والناس بتختار الأول عايزة كام ستيكر (5، 10، 15...) على حسب العدد اللي موجود
async function showPack(who, src, offset = 0) {
  const all = stickersOf(who, src);
  if (!all.length) {
    return src === 'panel'
      ? menu(who, T.admEmpty, [...navOf(src), { id: 'home', title: B.home }])
      : menu(who, T.packEmpty, navOf(src));
  }
  if (offset >= all.length) offset = 0;
  await clearMenu(who.jid);
  if (src === 'all' && offset === 0 && packsOn() && all.length > 1) return sendSections(who, all);

  const left = all.length - offset;
  const about = { pack: titleOf(src), count: all.length, people: byCreator(all).length };
  if (!who.admin && left > COUNT_STEPS[0] + 1) {
    const body = offset === 0 ? fill(T.howMany, about) : fill(T.howManyMore, { n: left });
    return menu(who, body, [...countOptions(src, offset, left), ...navOf(src)]);
  }
  if (offset === 0) {
    if (!packsOn() || left === 1) await say(who.jid, fill(src === 'panel' ? T.admList : T.packHeader, about));
    else if (who.admin && about.people > 1) await say(who.jid, fill(T.admPacks, about));
  }
  return sendPortion(who, src, offset, who.admin ? adminPage() : left);
}

// اللي بيظهر لما حد يدوس على الستيكر: «Meedo GelGel Sound Sticker • اسم القسم» (أو اسم الستيكر).
// key: رقم الستيكر جوه بيانات الصورة (مش بيظهر لحد)، علشان لو اتبعتلنا تاني نعرفه على طول
const labelOf = (s) => ({ name: stickerName(), publisher: s.name || db.packName(s.pack), key: s.id });

// اختيارات «عايز كام ستيكر؟»: 5، 10، 15... لحد اللي فاضل، و«الكل» لو مش كتير.
// أي اختيار هيسيب ستيكر واحد لوحده في الآخر مش بيظهر
function countOptions(src, offset, left) {
  const opts = COUNT_STEPS.filter((n) => n < left - 1).map((n) => ({ id: `pn:${src}:${offset}:${n}`, title: fill(B.nStickers, { n }) }));
  if (left <= COUNT_STEPS[COUNT_STEPS.length - 1]) opts.push({ id: `pn:${src}:${offset}:${left}`, title: fill(B.allN, { n: left }) });
  return opts;
}

// يبعت n ستيكر (في باكدج، أو واحد واحد لو one)، وبعدين يسأله عايز كام كمان
async function sendPortion(who, src, offset, n, one = false) {
  const all = stickersOf(who, src);
  if (!all.length) return menu(who, T.packEmpty, navOf(src));
  if (offset >= all.length) offset = 0;
  await clearMenu(who.jid);
  const list = who.admin ? byCreator(all).flat() : all; // الأدمن: ستيكرات كل شخص ورا بعض
  const most = !who.admin ? PACKS_PAGE : one ? GALLERY_PAGE : adminPage();
  let size = Math.min(Math.max(1, n), most);
  if (!one && list.length - offset - size === 1) size++; // ما نسيبش ستيكر واحد ييجي لوحده المرة الجاية
  const page = list.slice(offset, offset + size);
  const packs = await sendStickers(who, page, { info: who.admin, name: titleOf(src), one });

  const next = offset + page.length;
  const left = all.length - next;
  const options = [];
  if (left > 0 && who.admin) {
    const more = Math.min(most, left);
    options.push({ id: one ? `po:${src}:${next}:${more}` : `pk1:${src}:${next}`, title: fill(B.more, { n: more }) });
  } else if (left > 0) {
    options.push(...countOptions(src, next, left));
  }
  const withSound = packs.some((p) => p.sound);
  if (packs.length) options.push({ id: `po:${src}:${offset}:${page.length}`, title: B.oneByOne });
  if (withSound && who.admin && db.setting('packTest')?.basic !== 'ok') options.push({ id: 'adm:packtest', title: B.packTrouble });
  if (who.admin) options.push({ id: `adm:delq:${src === 'panel' ? 'all' : src}`, title: B.delPick });
  const rest = left > 0 ? fill(who.admin ? T.moreLeft : T.howManyMore, { n: left }) : T.allShown;
  return underPacks(who, packs, rest, [...options, ...navOf(src)]);
}

// «كل الأقسام»: كل قسم في باكدج لوحده باسمه، من غير ما يسأله عايز كام
async function sendSections(who, all) {
  const order = [...db.packs().map((p) => p.id), ...all.map((s) => s.pack)];
  const sections = [...new Set(order)].map((id) => all.filter((s) => s.pack === id && hasSound(s))).filter((g) => g.length);
  const groups = sections.map((list) => ({ title: `${stickerName()} • ${db.packName(list[0].pack)}`, list }));
  const silent = all.filter((s) => !hasSound(s)); // الأدمن بس: القديمة اللي من غير صوت في باكدج لوحدها
  if (silent.length) groups.push({ title: `${T.silentPack} • ${stickerName()}`, list: silent });
  await say(who.jid, fill(T.sectionsHeader, { count: all.length, n: groups.length }));
  const packs = await sendStickers(who, all, { info: who.admin, groups });
  const options = [];
  if (packs.length) options.push({ id: `po:all:0:${who.admin ? GALLERY_PAGE : PACKS_PAGE}`, title: B.oneByOne });
  if (packs.some((p) => p.sound) && who.admin && db.setting('packTest')?.basic !== 'ok') options.push({ id: 'adm:packtest', title: B.packTrouble });
  if (who.admin) options.push({ id: 'adm:delq:all', title: B.delPick });
  return underPacks(who, packs, T.allShown, [...options, ...navOf('all')]);
}

// الرسالة اللي تحت الباكدجات، وبعدها الاختيارات
async function underPacks(who, packs, rest, options) {
  if (!packs.length) return menu(who, rest, options);
  const withSound = packs.some((p) => p.sound);
  // تحت الباكدج: لو فيه ستيكر طلع من غير صوت يبعتهولنا، وبيرجعله لوحده بصوته
  await say(who.jid, withSound ? `${T.packSent}\n\n${T.packAskId}` : T.packSentSilent);
  return menu(who, `${rest}\n${T.packShut}`, options);
}

const stickerInfo = (s) =>
  fill(T.stickerInfo, { pack: db.packName(s.pack), date: dateOf(s), creator: creatorLine(s) }) +
  (s.name ? `\n🏷 ${s.name}` : '') +
  (hasSound(s) ? '' : `\n${T.addSound}`);

// كل الستيكرات بتتبعت في باكدجات واتساب والصوت جوه كل ستيكر، إلا لو هو ستيكر واحد بس.
// one = واحد واحد من غير باكدج. info = للأدمن: الباكدج باسم اللي عمل الستيكرات، وتحته الأسامي والأرقام.
// ستيكر ما ينفعش يدخل باكدج خالص بيتبعت لوحده، فمفيش ستيكر بينقص. بيرجّع الباكدجات اللي اتبعتت
async function sendStickers(who, list, { info = false, name = '', one = false, groups } = {}) {
  if (info) await resolvePhones(list);
  if (one || list.length < 2 || !packsOn()) {
    await sendOneByOne(who, list, info);
    return [];
  }
  const plans = planPacks(groups || (info ? adminGroups(list) : [{ title: `${stickerName()} • ${name}`, list }]));
  // الباكدج الكبير اللي لسه ما اترفعش بياخد وقت، فنقوله
  const fresh = plans.flatMap((g) => g.packs).filter((p) => !p.ready);
  if (fresh.reduce((sum, p) => sum + p.bytes, 0) / uploadSpeed() > 6) {
    // العدد كله اللي هيوصله، مش اللي لسه بيترفع بس
    const every = plans.flatMap((g) => g.packs);
    const n = plans.reduce((sum, g) => sum + g.packs.reduce((x, p) => x + p.list.length, 0) + g.alone.length, 0);
    const packs = every.length === 2 ? 'باكدجين' : `${every.length} ${every.length > 10 ? 'باكدج' : 'باكدجات'}`;
    await say(who.jid, fill(every.length > 1 ? T.packWaitMany : T.packWait, { n, packs }));
  }
  const done = [];
  for (const plan of plans) {
    for (const p of plan.packs) {
      let took;
      try {
        took = await sendPack(who, p);
      } catch (e) {
        packCache.delete(plan.key); // المرة الجاية نعمله من الأول
        console.error('❌ الباكدج ما اتبعتش، هيتبعتوا واحد واحد:', e.message);
        await say(who.jid, T.packFailed);
        await sendOneByOne(who, p.list, info);
        continue;
      }
      done.push(p);
      if (info) await say(who.jid, packInfo(p.list) + (took ? `\n⏱ ${took}` : ''));
      await sleep(700);
    }
    if (plan.packs.length && plan.alone.length) await say(who.jid, T.packAlone);
    await sendOneByOne(who, plan.alone, info);
  }
  return done;
}

// الباكدج ده بتاع مين: اسم ورقم اللي عمل الستيكرات، ولو كذا شخص كل واحد في سطر وجنبه عمل كام
function packInfo(list) {
  const people = byCreator(list);
  const about = { count: list.length, pack: [...new Set(list.map((s) => db.packName(s.pack)))].join('، ') };
  const text = people.length > 1
    ? fill(T.creatorsPack, { ...about, list: people.map((g) => `${creatorLine(g[0])} · ${fill(B.stickers, { n: g.length })}`).join('\n') })
    : fill(T.creatorPack, { ...about, creator: creatorLine(list[0]) });
  return list.every(hasSound) ? text : `${text}\n${T.addSound}`;
}

// ستيكر ستيكر، وللأدمن: تحت كل ستيكر رقمه واسم ورقم اللي عمله
async function sendOneByOne(who, list, info) {
  for (const s of list) {
    try {
      await deliver(who.jid, s);
    } catch (e) {
      console.error(`❌ ستيكر ${db.num(s)} ما اتبعتش:`, e.message);
    }
    if (info) await say(who.jid, stickerInfo(s));
    await sleep(700);
  }
}

// ---------- للأدمن: الستيكرات مترتبة حسب اللي عملها (ستيكرات كل شخص ورا بعض)
function byCreator(list) {
  const groups = new Map();
  for (const s of list) {
    const k = s.owner || s.ownerName || '?';
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(s);
  }
  return [...groups.values()];
}

/**
 * باكدجات الأدمن: كل شخص عنده ستيكرين أو أكتر ليه باكدج باسمه، واللي عندهم ستيكر واحد بيتجمعوا في باكدج واحد
 * (ولو هو شخص واحد بس، ستيكره بيدخل مع أصغر باكدج)، علشان مفيش ستيكر ييجي لوحده.
 * والستيكرات القديمة اللي من غير صوت في باكدج لوحدها، علشان باقي الباكدجات تبقى كلها بصوت
 */
function adminGroups(list) {
  const people = byCreator(list.filter(hasSound));
  const groups = people.filter((g) => g.length > 1);
  const ones = people.filter((g) => g.length === 1).flat();
  if (ones.length > 1 || !groups.length) groups.push(ones);
  else if (ones.length) groups.reduce((a, b) => (b.length < a.length ? b : a)).push(ones[0]);
  const named = groups.filter((g) => g.length).map((g) => {
    const names = byCreator(g).map((x) => x[0].ownerName || '؟');
    const some = names.length < 4 ? names.map((x) => short(x, 20)).join(' + ') : `${names.length} أشخاص`;
    return { title: `${names.length > 1 ? `👥 ${some}` : `👤 ${short(names[0], 40)}`} • ${stickerName()}`, list: g };
  });
  const silent = list.filter((s) => !hasSound(s));
  return silent.length ? [...named, { title: `${T.silentPack} • ${stickerName()}`, list: silent }] : named;
}

// ---------- الباكدج: رسالة واحدة فيها كل الستيكرات بأصواتها (stickerpack.js)
const PACKS_OK = packSupported();
// /stickerpack off = المعرض يرجع يبعت واحد واحد
const packsOn = () => PACKS_OK && db.setting('packs', true);
// واتساب عايز إيموجي لكل ستيكر في الباكدج: بناخده من اسم الباكج (😂 ميمز مصرية ← 😂)
const short = (text, n) => [...text].slice(0, n).join(''); // من غير ما يقطع إيموجي من نصه
const emojiOf = (name) => String(name).match(/\p{Extended_Pictographic}\uFE0F?/u)?.[0] || '🔊';
const bytesOf = (files) => files.reduce((sum, f) => sum + f.webp.length + (f.ogg?.length || 0), 0);

// سرعة رفع النت (بايت في الثانية): بنقيسها من كل ملف بيترفع، علشان الباكدج ما ياخدش أكتر من دقيقة
const PACK_SECONDS = 45;
const SPEED_FILE = join(DATA_DIR, 'speed.json');
let speed = 0;
try {
  speed = Number(JSON.parse(readFileSync(SPEED_FILE, 'utf8')).speed) || 0;
} catch {
  // لسه ما اتقاستش
}
const uploadSpeed = () => speed || 150 * 1024;
function measureSpeed(bytes, ms) {
  if (bytes < 100 * 1024) return; // ملف صغير ما بيبيّنش السرعة
  const now = (bytes * 1000) / Math.max(1, ms);
  speed += (now - speed) * (!speed ? 1 : bytes > 1024 * 1024 ? 0.7 : 0.3); // الملف الكبير قياسه أدق
  try {
    writeFileSync(SPEED_FILE, JSON.stringify({ speed: Math.round(speed) }));
  } catch {
    // مش مهم، هنقيسها تاني
  }
}
// أول مرة بس: بنرفع ستيكر من المعرض من غير ما نبعته لحد، علشان نعرف السرعة قبل أول باكدج
async function learnSpeed() {
  const s = !speed && packsOn() && db.stickers().find((x) => x.animated !== false);
  if (!s) return;
  try {
    await prepareWAMessageMedia({ sticker: readFileSync(db.file(s.id, 'webp')) }, { upload: sock.waUploadToServer });
  } catch (e) {
    console.error('ℹ️ سرعة النت ما اتقاستش:', e.message);
  }
}

/**
 * ستيكر جاهز للباكدج: { s, webp, ogg, animated, emojis, waveform }
 * why = ليه ما ينفعش يدخل باكدج (null = ينفع). صوته أطول من 30 ثانية = 'long': بيتبعت لوحده بصوته كله
 */
function packFile(s) {
  try {
    const sound = hasSound(s) ? readFileSync(db.file(s.id, 'ogg')) : null;
    const { ogg, waveform, ...fit } = fitPack({
      webp: readFileSync(db.file(s.id, 'webp')),
      ogg: sound,
      waveform: Buffer.from(s.waveform || '', 'base64'),
    });
    const webp = labelSticker(fit.webp, ogg, labelOf(s));
    return {
      s,
      webp,
      ogg,
      waveform,
      animated: webpInfo(webp).animated,
      emojis: [emojiOf(db.packName(s.pack))],
      why: packProblem({ webp, ogg }),
    };
  } catch {
    return { s, why: 'broken' }; // فيه مشكلة في ملفه: ما نوقفش الباقيين علشانه
  }
}
// صورة ثابتة تنفع في باكدج متحرك: نفس الصورة مرتين ورا بعض، وشكلها ما بيتغيّرش
const moving = (f) => (f.animated ? f : { ...f, webp: addExif(stillToAnimated(f.webp), readExif(f.webp)), animated: true });

/** يقسم الستيكرات باكدجات قد بعض، علشان ما يفضلش ستيكر لوحده في الآخر */
function split(files, maxBytes) {
  const most = Math.floor(files.length / PACK_MIN);
  for (let n = Math.ceil(files.length / PACK_MAX); ; n++) {
    const at = (i) => Math.round((i * files.length) / n);
    const parts = Array.from({ length: n }, (_, i) => files.slice(at(i), at(i + 1)));
    if (n >= most || parts.every((p) => bytesOf(p) <= maxBytes)) return parts;
  }
}

/**
 * groups: [{ title, list }] ← [{ packs: [{ title, list, sound, bytes, files, ready }], alone: [ستيكرات لوحدها], key }]
 * نفس الستيكرات بنفس الأصوات والأسماء = نفس الباكدجات، فمش بنرفعها تاني لمدة 12 ساعة.
 */
const packCache = new Map(); // key -> plan
const PACK_CACHE_MS = 12 * 60 * 60 * 1000;
function planPacks(groups) {
  // الباكدج لازم كله متحرك أو كله ثابت، فالصورة وسط المتحركين بتدخل متحركة هي كمان (moving).
  // إلا لو الأدمن جرّب بـ /packtest وما اشتغلتش عنده: الصور بتبقى في باكدج لوحدها
  const apart = ['silent', 'shut'].includes(db.setting('packTest')?.photos);
  const plans = groups.map(({ title, list }) => {
    const files = list.map(packFile);
    const key = sha256(JSON.stringify([title, apart, files.map((f) => [f.webp && sha256(f.webp), f.ogg && sha256(f.ogg), f.emojis])]));
    const hit = packCache.get(key);
    if (hit && Date.now() - hit.at < PACK_CACHE_MS) return hit;
    const good = files.filter((f) => !f.why);
    let kinds = [good.filter((f) => f.animated), good.filter((f) => !f.animated)];
    if (!apart && kinds.every((k) => k.length)) kinds = [good.map(moving)];
    return { title, list, key, at: Date.now(), kinds: kinds.filter((k) => k.length > 1) };
  });
  const fresh = plans.filter((p) => p.kinds);

  // لو اللي هيترفع أكتر من اللي النت يقدر عليه: ناخد نسخة أخف من الستيكرات التقيلة، وبعدها نقسم باكدجات أصغر
  const files = fresh.flatMap((p) => p.kinds.flat());
  const budget = uploadSpeed() * PACK_SECONDS;
  let total = bytesOf(files);
  for (const f of [...files].sort((a, b) => b.webp.length - a.webp.length)) {
    if (total <= budget) break;
    const light = f.animated && lighter(f.webp);
    if (!light) continue;
    total -= f.webp.length - light.length;
    f.webp = light;
  }
  const maxBytes = Math.min(PACK_MAX_BYTES, Math.max(1.5 * 1024 * 1024, budget));
  for (const p of fresh) {
    const parts = p.kinds.flatMap((k) => split(k, maxBytes));
    p.packs = parts.map((part, i) => ({
      title: `${short(p.title, 110)}${parts.length > 1 ? ` (${i + 1})` : ''}`,
      list: part.map((f) => f.s),
      sound: Boolean(part[0].ogg),
      bytes: bytesOf(part),
      files: part,
      ready: null, // Promise لرسالة الباكدج بعد ما يترفع
    }));
    const inside = new Set(p.packs.flatMap((x) => x.list));
    p.alone = p.list.filter((s) => !inside.has(s));
    delete p.kinds;
    packCache.set(p.key, p);
    if (packCache.size > 50) packCache.delete(packCache.keys().next().value);
  }
  return plans;
}

// يرفع الباكدج (لو لسه ما اترفعش) ويبعته. بيرجّع حجمه والوقت اللي خده في الرفع
async function sendPack(who, p) {
  const from = Date.now();
  const cached = Boolean(p.ready);
  p.ready ??= makeStickerPack(sock, { name: p.title, stickers: p.files, logger }).then(
    (message) => {
      p.files = null; // اترفع خلاص، فمش محتاجين ملفاته في الذاكرة
      return message;
    },
    (e) => {
      p.ready = null;
      throw e;
    },
  );
  const message = await p.ready;
  const took = `${(p.bytes / 1024 / 1024).toFixed(1)} ميجا في ${Math.max(1, Math.round((Date.now() - from) / 1000))} ثانية`;
  keep(await sendStickerPack(sock, who.jid, message));
  console.log(`📦 باكدج «${p.title}» (${p.list.length} ستيكر${cached ? '' : `، ${took}`}) اتبعت لـ ${who.name}`);
  return cached ? '' : took;
}

// ---------- /packtest: باكدج صغير وسؤال واحد: فتح وصوته اشتغل؟
//   basic  = 3 ستيكرات من المعرض، بنفس الطريقة اللي بيتبعت بيها أي باكدج
//   photos = لو اشتغل: صور وسط المتحركين. لو ما اشتغلتش، الصور بتبقى في باكدج لوحدها
// ولو ما اشتغلش بنشوف المشكلة فين، بباكدج صوت واتساب نفسه اللي عامله (الأدمن بعته للبوت قبل كده):
//   real = هو نفسه من غير تغيير، copy = نفس ستيكراته بس البوت اللي عمل الباكدج، pics = صورنا بأصواته
const DEBUG_DIR = join(DATA_DIR, 'debug');
const heardIn = new Map(); // jid الأدمن -> { step, sounds, pictures } علشان نعرف ستيكر التجربة لو بعتهولنا

/** آخر باكدج بصوت واتساب نفسه عامله من اللي الأدمن بعتهم للبوت: { raw, wrap, zip }، أو null */
function savedPack() {
  const names = existsSync(DEBUG_DIR) ? readdirSync(DEBUG_DIR).filter((f) => /^pack-\d+\.json$/.test(f)).sort().reverse() : [];
  for (const f of names) {
    try {
      const { raw, wrap, name, ours } = JSON.parse(readFileSync(join(DEBUG_DIR, f), 'utf8'));
      if (!wrap || ours || String(name).includes(stickerName())) continue; // من غير صوت، أو باكدج البوت اللي عامله
      const pack = { raw: Buffer.from(raw, 'base64'), wrap, zip: readFileSync(join(DEBUG_DIR, f.replace('.json', '.zip'))) };
      if (openPack(pack.raw, pack.zip).some((s) => s.ogg)) return pack;
    } catch {
      // ملف ناقص: نشوف اللي قبله
    }
  }
  return null;
}

const galleryFiles = () => db.stickers().map(packFile).filter((f) => f.ogg && !f.why);
const basicFiles = () => galleryFiles().filter((f) => f.animated).sort((a, b) => a.ogg.length - b.ogg.length).slice(0, PACK_MIN);
function photoFiles() {
  const photos = galleryFiles().filter((f) => !f.animated).slice(0, 2);
  return photos.length ? [...photos, ...basicFiles()].slice(0, PACK_MIN).map(moving) : [];
}

/** ستيكرات التجربة ورسالتها. من غير ستيكرات = التجربة دي مش هتنفع دلوقتي */
async function testPack(step) {
  const build = async (stickers) => ({
    stickers,
    message: stickers.length >= PACK_MIN && (await makeStickerPack(sock, { name: `${stickerName()} • 🧪`, stickers, logger })),
  });
  if (step === 'basic') return build(basicFiles());
  if (step === 'photos') return build(photoFiles());
  const real = savedPack();
  if (!real) return { stickers: [] };
  const theirs = openPack(real.raw, real.zip).filter((s) => s.ogg);
  if (step === 'real') {
    // واتساب بيمسح ملف الباكدج من عنده بعد فترة: لو اتمسح مش هينفع يتبعت زي ما هو
    const message = samePack(real);
    const alive = await downloadContentFromMessage(message, 'sticker-pack').then((file) => file.destroy?.() || true, () => false);
    return { stickers: theirs, message: alive && message };
  }
  if (step === 'copy') return build(theirs.slice(0, PACK_MAX));
  return build(basicFiles().map((f, i) => {
    const { ogg, waveform } = theirs[i % theirs.length];
    return { ...f, ogg, waveform, webp: labelSticker(f.webp, ogg, labelOf(f.s)) };
  }));
}

async function packTest(who, step = 'basic') {
  if (!PACKS_OK) return say(who.jid, T.packsBroken);
  if (step === 'basic') await say(who.jid, T.packTestIntro);
  let stickers = [];
  let message;
  try {
    ({ stickers, message } = await testPack(step));
    if (message) keep(await sendStickerPack(sock, who.jid, message));
  } catch (e) {
    return say(who.jid, `❌ ${e.message}`);
  }
  if (!message && step === 'basic') return say(who.jid, T.packTestFew);
  if (!message) return step === 'real' ? packTest(who, 'copy') : packTestDone(who);
  db.setSetting('packTest', { ...(step !== 'basic' && db.setting('packTest')), step });
  heardIn.set(who.jid, {
    step,
    sounds: new Set(stickers.map((f) => f.ogg && sha256(f.ogg))),
    pictures: new Set(stickers.map((f) => pictureId(f.webp))),
  });
  return menu(who, { basic: T.packTestAsk, photos: T.packTestAskPhotos }[step] || T.packTestAskMore, [
    { id: `adm:pt:${step}:ok`, title: B.testSound },
    { id: `adm:pt:${step}:silent`, title: B.testSilent },
    { id: `adm:pt:${step}:shut`, title: B.testShut },
  ]);
}

// الرد على تجربة: من الاختيارات، أو لوحده لو الأدمن دوس على ستيكر من الباكدج فاتبعت هنا
async function packTestAnswer(who, step, answer) {
  const results = { ...db.setting('packTest') };
  if (results.step !== step) return; // رد على تجربة قديمة
  delete results.step;
  heardIn.delete(who.jid);
  results[step] = answer;
  db.setSetting('packTest', results);
  const ok = answer === 'ok';
  if (step === 'basic') db.setSetting('packs', ok);
  const next = { basic: ok ? 'photos' : 'real', real: ok ? 'copy' : null, copy: ok ? 'pics' : null }[step];
  if (next === 'real' && !savedPack()) {
    db.setSetting('packTest', { ...results, step: 'send' }); // مستنيين باكدج واتساب عامله
    return say(who.jid, T.packTestSend);
  }
  return next ? packTest(who, next) : packTestDone(who);
}

async function packTestDone(who) {
  const { step, ...results } = db.setting('packTest') || {};
  db.setSetting('packTest', results);
  const back = [{ id: 'gal', title: B.gallery }, { id: 'adm', title: B.admBack }];
  if (results.basic === 'ok') return menu(who, T.packTestOk, back);
  const real = savedPack();
  await say(who.jid, fill(T.packTestReport, {
    version: VERSION,
    results: Object.entries(results).map(([k, v]) => `${k}: ${v}`).join('، '),
    details: JSON.stringify({ ours: basicFiles().map(sizesOf), real: real && describePack(real, real.zip), speed: Math.round(uploadSpeed() / 1024) }),
  }));
  return menu(who, T.packTestBad, back);
}

// الأدمن بعت باكدج: بنحفظ تفاصيله في data/debug علشان نقارن باكدجاتنا بيه
async function onPack(who, p) {
  const got = rawPack(p);
  let zip;
  let stickers;
  let details;
  try {
    const parts = [];
    for await (const part of await downloadContentFromMessage(p, 'sticker-pack')) parts.push(part);
    zip = Buffer.concat(parts);
    stickers = openPack(got.raw, zip);
    details = describePack(got, zip);
  } catch (e) {
    return say(who.jid, fill(T.packUnreadable, { error: e.message }));
  }
  const sound = stickers.filter((s) => s.ogg).length;
  const ours = String(p.name).includes(stickerName());
  // الأدمن وهو بيجرّب /packtest: بنقوله الباكدج متعمل إزاي. غير كده الباكدج ستيكراتها بتتضاف زي أي ستيكرات
  const testing = who.admin && db.setting('packTest')?.step === 'send';
  if (who.admin) {
    const file = join(DEBUG_DIR, `pack-${Date.now()}`);
    mkdirSync(DEBUG_DIR, { recursive: true });
    writeFileSync(`${file}.zip`, zip);
    writeFileSync(`${file}.json`, JSON.stringify({ name: p.name, ours, ...details, raw: got.raw.toString('base64') }, null, 1));
  }
  if (!testing) return addPack(who, stickers);
  await say(who.jid, fill(T.packRead, { name: p.name || '؟', count: stickers.length, sound }));
  if (sound) await say(who.jid, sameAsOurs(got, stickers) ? T.packSame : T.packOther);
  await say(who.jid, fill(T.packDetails, { details: JSON.stringify(details) }));
  if (savedPack()) return packTest(who, 'real'); // كنا مستنيينه علشان نكمّل التجربة
}

// باكدج كاملة اتبعتت: كل ستيكر فيها بصوت ومش موجود عندنا بيتضاف، زي ما يكون بعت الستيكرات واحد واحد
async function addPack(who, stickers) {
  if (pendingCount(who.jid) >= MAX_BATCH) return tooMany(who);
  let silent = 0;
  let there = 0;
  let added = 0;
  const seen = new Set();
  for (const st of stickers) {
    if (!st.ogg) {
      silent++;
      continue;
    }
    const key = `${sha256(st.ogg)}|${pictureId(st.webp)}`;
    if (seen.has(key)) continue; // نفس الستيكر متكرر جوه الباكدج
    seen.add(key);
    if (findSticker(st.webp, st.ogg)) {
      there++;
      continue;
    }
    const base = join(TMP, randomUUID());
    const item = { kind: 'sticker', webp: `${base}.webp`, ogg: `${base}.ogg`, animated: st.animated, imported: true };
    try {
      writeFileSync(item.webp, st.webp);
      Object.assign(item, await importSound(st.ogg, item.ogg, { mimetype: st.mimetype, waveform: st.waveform }));
    } catch (e) {
      for (const f of [item.webp, item.ogg]) rmSync(f, { force: true });
      if (e.code === 'SILENT') silent++;
      else console.error('❌ pack sticker failed:', e.message);
      continue;
    }
    await addPending(who, item, null);
    added++;
  }
  if (!added) return say(who.jid, fill(T.packNothing, { silent, there }));
  const extra = (silent ? fill(T.packSkipSilent, { n: silent }) : '') + (there ? fill(T.packSkipThere, { n: there }) : '');
  await say(who.jid, fill(T.packAdded, { n: added, extra }));
  return askPack(who);
}

async function sendWithSound(who, s, n = db.num(s)) {
  if (!hasSound(s)) return who.admin ? sendOneByOne(who, [s], true) : say(who.jid, T.silentSticker);
  let size;
  try {
    size = sizesOf({ webp: readFileSync(db.file(s.id, 'webp')), ogg: readFileSync(db.file(s.id, 'ogg')) });
    await deliver(who.jid, s);
  } catch (e) {
    console.error(`❌ ستيكر ${n} ما اتبعتش:`, e.message);
    return say(who.jid, T.notSent);
  }
  console.log(`🔊 ستيكر ${n} (${size}) اتبعت لوحده بصوته لـ ${who.name}`);
  if (who.admin) await resolvePhones([s]);
  return say(who.jid, T.fromPack + (who.admin ? `\n${creatorLine(s)}\n🧩 ${size}` : ''));
}

// الستيكر ده أنهي واحد في المعرض؟ بنعرفه من الصورة نفسها، فبيشتغل حتى لو الاسم اللي عليه اتغيّر
const pictures = new Map(); // id الستيكر -> بصمات صورته: الأصلية، والنسخ اللي ممكن تدخل الباكدج
function picturesOf(s) {
  if (!pictures.has(s.id)) {
    try {
      const file = readFileSync(db.file(s.id, 'webp'));
      const fit = fitPack({ webp: file }).webp;
      pictures.set(s.id, [...new Set([file, fit])].flatMap((x) => [x, lighter(x)]).filter(Boolean).map(pictureId));
    } catch {
      return [];
    }
  }
  return pictures.get(s.id);
}
function stickerByPicture(webp, all = false) {
  const id = pictureId(webp);
  const same = db.stickers().filter((s) => (all || s.sound !== false) && picturesOf(s).includes(id));
  if (same.length < 2) return same[0];
  // نفس الفيديو معمول منه كذا ستيكر بأصوات مختلفة: بصمة صوته مكتوبة في بيانات الستيكر
  const about = readExif(webp);
  const sound = about?.['source-sound-sha256'] || about?.['sound-sha256'];
  return same.find((s) => soundShaOf(s) === sound) || same[0];
}
// الستيكر اللي اتبعت ده أنهي واحد في المعرض؟ (أو undefined لو مش عندنا)
// الأول من الرقم اللي جوه بياناته، وبعدين من صوته، وبعدين من صورته. all = حتى اللي من غير صوت (للأدمن)
function findSticker(webp, sound, all = false) {
  const about = readExif(webp);
  const own = db.get(Number(about?.['meedo-sticker']));
  if (own && (all || hasSound(own))) return own;
  if (sound) {
    const sounds = [sha256(sound), about?.['source-sound-sha256']].filter(Boolean);
    const same = db.stickers().filter((s) => hasSound(s) && sounds.includes(soundShaOf(s)));
    if (same.length) return same.find((s) => picturesOf(s).includes(pictureId(webp))) || same[0];
  }
  return stickerByPicture(webp, all);
}
// بعت الستيكر نفسه، واتبعت من غير صوته (واتساب عنده ما خدش الصوت من الباكدج)
async function silentFromPack(who, msg) {
  let webp;
  let s;
  try {
    webp = await downloadMediaMessage(msg, 'buffer', {}, { logger, reuploadRequest: sock.updateMediaMessage });
    s = findSticker(webp, null);
  } catch {
    return false; // مش قادرين ننزّله أو مش WebP: يبقى مش بتاعنا
  }
  const test = heardIn.get(who.jid);
  if (test?.pictures.has(pictureId(webp))) {
    await say(who.jid, T.packTestSilent);
    await packTestAnswer(who, test.step, 'silent');
    return true;
  }
  if (!s) return false;
  await sendWithSound(who, s);
  return true;
}

// يبعت ستيكر محفوظ
async function deliver(jid, s) {
  const webp = readFileSync(db.file(s.id, 'webp'));
  const label = labelOf(s);
  const animated = s.animated !== false;
  if (s.sound === false) {
    // ستيكر من غير صوت (حد بعته للبوت كده)
    keep(await sock.sendMessage(jid, { sticker: labelSticker(webp, null, label), isAnimated: animated }));
    return;
  }
  const ogg = readFileSync(db.file(s.id, 'ogg'));
  keep(await sendSoundSticker(sock, jid, {
    webp: labelSticker(webp, ogg, label),
    ogg,
    seconds: s.seconds,
    waveform: s.waveform,
    animated,
  }));
}

// ======================= النشر =======================
// nums: أنهي أرقام تتنشر في الباكج ده (من غير nums = كلهم). الباقي بيفضل مستني باكج
async function publish(who, pid, nums = null) {
  const pending = pendings.get(who.jid);
  if (!pending?.items.length) {
    await say(who.jid, T.videoFirst);
    return showCreate(who);
  }
  clearTimeout(askTimers.get(who.jid));
  askTimers.delete(who.jid);
  menus.delete(who.jid);
  // الستيكرات المعمولة Forward بتتنشر مع أول باكج يختاره
  const items = nums ? pending.items.filter((it) => nums.includes(it.no) || !isMade(it)) : pending.items;
  const rest = pending.items.filter((it) => !items.includes(it));
  if (rest.length) {
    pending.items = rest;
    pending.at = Date.now();
    pending.asked = true;
  } else {
    pendings.delete(who.jid);
  }
  await say(who.jid, items.length > 1 ? fill(T.workingMany, { n: items.length }) : T.working);
  const done = [];
  const made = []; // اللي اتعملوا جديد (من فيديو أو صورة + فويس): دول بس اللي بيتبعتوا لصاحبهم
  for (const item of items) {
    const s = await addToGallery(who, pid, item);
    if (s) done.push(s);
    if (s && (item.kind === 'video' || item.fresh)) made.push(s);
  }
  if (!done.length) return pendingCount(who.jid) ? showChoosePack(who) : undefined;
  const pack = db.packName(pid);
  // كل الستيكرات اللي اتضافت بتتبعتله بصوتها (من 2 وطالع في باكدج)
  let packs = [];
  try {
    if (done.length > 1) packs = await sendStickers(who, done, { name: pack });
    else await deliver(who.jid, done[0]);
  } catch (e) {
    console.error('❌ send failed:', e.message);
    await say(who.jid, T.sendFailed);
  }
  const added = done.length - made.length;
  let body;
  if (!made.length) body = fill(done.length > 1 ? T.added : T.addedOne, { n: done.length, pack });
  else if (done.length > 1) body = fill(T.publishedMany, { n: done.length, pack });
  else body = fill(T.published, { pack });
  if (made.length && added) body += '\n' + fill(T.addedToo, { n: added });
  if (packs.length) body += `\n\n${packs.some((x) => x.sound) ? T.packSent : T.packSentSilent}`;
  if (pendingCount(who.jid) && !pending.finalizing) {
    // لسه فيه أرقام ما اتحطتش في باكج: نسأله عليها
    await say(who.jid, body);
    await showChoosePack(who);
  } else {
    await menu(who, body, [
      { id: 'gal', title: B.galleryShort },
      { id: 'new', title: B.newSticker },
      { id: 'end', title: B.finish },
    ]);
  }
  if (!who.admin) await tellAdmins(who, done, pack);
}

// الأدمن بيوصله كل ستيكر جديد حد ضافه، وتحته اسم ورقم اللي عمله (ولو مش عاجبه يبعته ويمسحه)
const adminChats = () => db.setting('adminChats', []);
function rememberAdmin(who) {
  if (who.admin && !adminChats().includes(who.jid)) db.setSetting('adminChats', [...adminChats(), who.jid].slice(-5));
}
async function tellAdmins(from, list, pack) {
  for (const jid of adminChats()) {
    if (jid === from.jid) continue;
    const admin = { jid, admin: true, name: B.you };
    try {
      await say(jid, fill(T.newForAdmin, { name: from.name, n: list.length, pack }));
      await sendStickers(admin, list, { info: true });
    } catch (e) {
      console.error('❌ الأدمن ما وصلهوش الستيكر الجديد:', e.message);
    }
  }
}

// يعمل الستيكر من الفيديو، أو ياخد الستيكر اللي اتبعت زي ما هو، وينشره في المعرض
async function addToGallery(who, pid, item) {
  const id = db.nextStickerId();
  const outBase = join(db.files, String(id));
  try {
    let made;
    if (item.kind === 'video') {
      made = await enqueue(() =>
        buildSoundSticker(item.path, {
          start: item.start,
          duration: item.duration,
          outBase,
          packName: stickerName(),
          publisher: db.packName(pid),
        }),
      );
    } else {
      renameSync(item.webp, `${outBase}.webp`);
      if (item.ogg) renameSync(item.ogg, `${outBase}.ogg`);
      made = { seconds: item.seconds, waveform: item.waveform, sound: Boolean(item.ogg), animated: item.animated };
    }
    const silent = made.sound === false;
    const s = db.addSticker({
      id,
      pack: pid,
      owner: who.owner,
      ownerName: who.name,
      ownerNumber: who.number || null,
      ownerLid: who.lid || null,
      created: new Date().toISOString(),
      seconds: made.seconds,
      waveform: made.waveform,
      soundSha: silent ? null : sha256(readFileSync(`${outBase}.ogg`)),
      ...(silent && { sound: false }),
      ...(made.animated === false && { animated: false }),
    });
    console.log(`✅ ستيكر ${db.num(s)} اتنشر في ${db.packName(pid)} من ${who.name}`);
    return s;
  } catch (e) {
    rmSync(`${outBase}.webp`, { force: true });
    rmSync(`${outBase}.ogg`, { force: true });
    if (e.code === 'NO_AUDIO') await say(who.jid, T.noAudio);
    else if (e.code === 'SILENT') await say(who.jid, T.silent);
    else if (e.code === 'NO_VIDEO') await say(who.jid, T.noVideo);
    else {
      console.error('❌ build failed:', e.message);
      await say(who.jid, T.failed);
    }
    return null;
  } finally {
    for (const f of [item.path, item.webp, item.ogg]) if (f) rmSync(f, { force: true });
  }
}

// بصمة صوت الستيكر، علشان لو حد بعت ستيكر موجود في المعرض قبل كده نقوله
function soundShaOf(s) {
  if (s.soundSha === undefined && s.sound !== false) {
    try {
      s.soundSha = sha256(readFileSync(db.file(s.id, 'ogg')));
    } catch {
      s.soundSha = null;
    }
  }
  return s.soundSha;
}

// المسح للأدمن بس: الناس ما يقدروش يمسحوا الستيكرات بعد ما تتنشر
async function deleteSticker(who, id) {
  if (!who.admin) return say(who.jid, T.noDelete);
  const s = db.get(id);
  if (!s) return say(who.jid, T.notFound);
  const about = { pack: db.packName(s.pack), creator: creatorLine(s) };
  db.deleteSticker(s.id);
  console.log(`🗑 الأدمن مسح ستيكر من ${about.pack} (ملفاته في data/deleted)`);
  await say(who.jid, fill(T.deleted, about));
}

// كل زرار ليه id بيقول هو بيعمل إيه، فحتى الأزرار القديمة بتشتغل
async function act(who, id) {
  if (!/^adm:(delq|delnum|pick)/.test(id)) stickerWaits.delete(who.jid); // اختار حاجة تانية: مش مستنيين ستيكر
  const [a, x, y, z] = String(id).split(':');
  if (a !== 'test' && a !== 'skip') await clearMenu(who.jid); // اختار، فالاختيارات دي خلصت
  switch (a) {
    case 'adm': return who.admin ? adminAct(who, x, y, z) : showWelcome(who);
    case 'gal': return showGallery(who, Number(x) || 0);
    case 'new': return showCreate(who);
    case 'add': return ask(who, fill(T.addStickers, { max: MAX_BATCH }));
    case 'end':
      await clearMenu(who.jid);
      menus.delete(who.jid);
      return say(who.jid, T.bye);
    case 'pk': return showPack(who, srcOf(x), Number(y) || 0);
    case 'pk1': return showPack(who, srcOf(x), Number(y) || 0);
    case 'pn': return sendPortion(who, srcOf(x), Number(y) || 0, Number(z) || 5);
    case 'po': return sendPortion(who, srcOf(x), Number(y) || 0, Number(z) || 5, true);
    case 'go': return choosePack(who, Number(x));
    case 'gop': return showChoosePack(who, Number(x) || 0);
    case 'vs': return useVideo(who, x);
    case 'cancel':
      dropPending(who.jid);
      dropHalf(who.jid);
      dropVideoAsk(who.jid);
      await say(who.jid, T.cancelled);
      return showWelcome(who);
    case 'del': return deleteSticker(who, Number(x));
    case 'test': return say(who.jid, fill(T.testOk, { mode: MODE_NAMES[x] || x, cmd: `/buttons ${x}` }));
    case 'skip': return;
    default: return showWelcome(who);
  }
}

// يبعت نفس الاختيار بكل الأشكال، علشان تشوف أنهي واحد بيظهر على موبايلك
async function testModes(who) {
  await say(who.jid, T.testIntro);
  for (const mode of ['buttons', 'list', 'poll']) {
    await say(who.jid, fill(T.testLabel, { mode: MODE_NAMES[mode] }));
    const options = [{ id: `test:${mode}`, title: fill(B.testOption, { mode: MODE_NAMES[mode] }) }];
    if (mode === 'poll') options.push({ id: 'skip', title: B.pollFiller });
    try {
      await menu(who, fill(T.testBody, { mode: MODE_NAMES[mode] }), options, { mode });
    } catch (e) {
      await say(who.jid, `❌ ${e.message}`);
    }
    await sleep(800);
  }
  menus.delete(who.jid);
}

// ======================= الأدمن =======================
const owners = () => new Set(db.stickers().map((s) => s.owner)).size;

// الستيكرات اللي ملف من ملفاتها مش موجود في data (المفروض دايماً مفيش)
const missingFiles = () =>
  db.stickers()
    .filter((s) => (s.sound === false ? ['webp'] : ['webp', 'ogg']).some((ext) => !existsSync(db.file(s.id, ext))))
    .map((s) => db.num(s))
    .sort((a, b) => a - b);
const filesState = () => {
  const missing = missingFiles();
  if (missing.length) return fill(T.filesMissing, { n: missing.length });
  return db.count() ? T.filesOk : '';
};
const silentNums = () => db.stickers().filter((s) => !hasSound(s)).map((s) => db.num(s)).sort((a, b) => a - b);
// أول ما البوت يشتغل بيسمع كل أصوات المعرض في الخلفية: اللي صوته ساكت مش بيتبعت للناس، ورقمه بيظهر للأدمن
async function findQuiet() {
  for (const s of db.stickers()) {
    if (s.sound !== false && (await isSilent(db.file(s.id, 'ogg')).catch(() => false))) quiet.add(s.id);
  }
  if (silentNums().length) console.log(`🔇 ستيكرات من غير صوت: ${silentNums().join('، ')}`);
}

async function showAdmin(who) {
  const silent = silentNums();
  const state = filesState() + (silent.length ? `\n${fill(T.silentOnes, { n: silent.length })}` : '');
  await menu(who, fill(T.admPanel, { stickers: db.count(), state, people: owners(), packs: db.packs().length }), [
    { id: 'adm:list:0', title: B.admAll },
    { id: 'adm:delq:all', title: B.admDelete },
    { id: 'adm:wipe', title: B.admWipe },
    { id: 'adm:people', title: B.admPeople },
    { id: 'adm:packs', title: B.admPacks },
    { id: 'adm:settings', title: B.admSettings },
    { id: 'home', title: B.home },
  ]);
}

// مش معاه الستيكر اللي عايز يمسحه: بنبعتله الستيكرات واحد واحد (وتحت كل واحد بتاع مين)، ويبعتلنا واحد منهم
async function pickDelete(who, src, offset = 0) {
  const all = db.stickers(src === 'all' || src === 'list' ? undefined : Number(src));
  if (!all.length) return menu(who, T.admEmpty, [{ id: 'adm', title: B.admBack }, { id: 'home', title: B.home }]);
  if (offset >= all.length) offset = 0;
  const page = all.slice(offset, offset + PAGE);
  await sendStickers(who, page, { info: true, one: true });
  waitSticker(who, 'delete');
  const options = [];
  const left = all.length - offset - PAGE;
  if (left > 0) options.push({ id: `adm:pick:${src}:${offset + PAGE}`, title: fill(B.more, { n: Math.min(PAGE, left) }) });
  options.push({ id: 'adm', title: B.admBack });
  await menu(who, T.delSend, options);
}

async function askDelete(who, id, msg = null) {
  const s = db.get(id);
  if (!s) return say(who.jid, T.notFound);
  await resolvePhones([s]);
  try {
    if (msg) await replyOn(who.jid, msg, T.delThis); // هو لسه باعته: السؤال Reply عليه
    else await deliver(who.jid, s); // علشان تسمعه قبل ما تمسحه
  } catch (e) {
    console.error(`❌ ستيكر ${s.id} ما اتبعتش:`, e.message);
  }
  await menu(who, fill(T.delAsk, { pack: db.packName(s.pack), creator: creatorLine(s) }), [
    { id: `adm:yes:${s.id}`, title: B.yesDelete },
    { id: 'adm', title: B.no },
  ]);
}

async function showPeople(who) {
  await resolvePhones(db.stickers());
  const byOwner = new Map();
  for (const s of db.stickers()) {
    const p = byOwner.get(s.owner) || { s, count: 0 };
    p.count++;
    byOwner.set(s.owner, p);
  }
  const list = [...byOwner.values()]
    .sort((a, b) => b.count - a.count)
    .map(({ s, count }) => `${creatorLine(s)} · ${fill(B.stickers, { n: count })}`)
    .join('\n');
  await menu(who, list ? fill(T.people, { list }) : T.admEmpty, [{ id: 'adm', title: B.admBack }, { id: 'home', title: B.home }]);
}

async function adminAct(who, action, p1, p2) {
  switch (action) {
    case 'list': return showPack(who, 'panel', Number(p1) || 0);
    case 'delq':
    case 'delnum':
      // يبعتلنا الستيكر نفسه اللي عايز يمسحه (ولو مش معاه نبعتهوله الأول)
      waitSticker(who, 'delete');
      return menu(who, T.delSend, [
        { id: `adm:pick:${p1 || 'all'}:0`, title: B.delShow },
        { id: 'adm', title: B.admBack },
      ]);
    case 'pick': return pickDelete(who, p1, Number(p2) || 0);
    case 'ask': return askDelete(who, Number(p1));
    case 'yes':
      await deleteSticker(who, Number(p1));
      return showAdmin(who);
    case 'wipe':
      if (!db.count()) return menu(who, T.admEmpty, [{ id: 'adm', title: B.admBack }, { id: 'home', title: B.home }]);
      return menu(who, fill(T.wipeAsk, { n: db.count() }), [
        { id: 'adm:wipeyes', title: B.yesWipe },
        { id: 'adm', title: B.no },
      ]);
    case 'wipeyes': {
      const all = db.stickers();
      for (const s of all) db.deleteSticker(s.id);
      console.log(`🧨 الأدمن مسح ${all.length} ستيكر`);
      await say(who.jid, fill(T.wiped, { n: all.length }));
      return showAdmin(who);
    }
    case 'people': return showPeople(who);
    case 'packs': {
      const list = db.menuPacks().map((p) => `• ${p.name} (${db.count(p.id)})`).join('\n');
      return menu(who, fill(T.packsInfo, { list }), [{ id: 'adm', title: B.admBack }, { id: 'home', title: B.home }]);
    }
    case 'packtest': return packTest(who);
    case 'pt': return packTestAnswer(who, p1, p2);
    case 'packmode':
      db.setSetting('packs', !db.setting('packs', true));
      return adminAct(who, 'settings');
    case 'settings':
      return menu(who, fill(T.settings, {
        label: stickerName(),
        mode: MODE_NAMES[buttonsMode()],
        packs: !PACKS_OK ? T.packsBroken : packsOn() ? T.packsOn : T.packsOff,
      }), [
        ...(PACKS_OK ? [{ id: 'adm:packmode', title: packsOn() ? B.packsTurnOff : B.packsTurnOn }] : []),
        { id: 'adm', title: B.admBack },
        { id: 'home', title: B.home },
      ]);
    default: return showAdmin(who);
  }
}

async function adminCommand(who, text) {
  const [cmd, ...rest] = text.split(/\s+/);
  const arg = rest.join(' ').trim();
  switch (cmd.toLowerCase()) {
    case '/addpack': {
      const names = arg.split(/[,،]/).map((s) => s.trim()).filter(Boolean);
      if (!names.length) return say(who.jid, 'اكتب كده: /addpack 🦁 حيوانات');
      const added = names.filter((n) => db.addPack(n));
      const skipped = names.filter((n) => !added.includes(n));
      let msg = added.length ? `✅ اتضاف: ${added.join('، ')}` : '';
      if (skipped.length) msg += `${msg ? '\n' : ''}⚠️ موجود قبل كده: ${skipped.join('، ')}`;
      return say(who.jid, msg);
    }
    case '/delpack': {
      const r = db.deletePack(arg);
      if (!r) return say(who.jid, '🤷‍♂️ مفيش باكج بالاسم ده. ابعت /packs تشوف الأسماء.');
      return say(who.jid, `🗑 «${r.pack.name}» اتمسح، و${r.moved} ستيكر اتنقلوا لـ «${db.packName(MISC_ID)}».`);
    }
    case '/packrename':
    case '/renamepack': {
      const [oldName, newName] = arg.split('=').map((s) => s?.trim());
      if (!oldName || !newName) return say(who.jid, 'اكتب كده: /renamepack قطط = 🐱 قطط وحيوانات');
      const p = db.renamePack(oldName, newName);
      return say(who.jid, p ? `✏️ بقى اسمه «${p.name}».` : '🤷‍♂️ مفيش باكج بالاسم ده.');
    }
    case '/packs': {
      const list = db.menuPacks().map((p) => `• ${p.name} (${db.count(p.id)})`).join('\n');
      return say(who.jid, `📦 *الباكجات:*\n${list}\n\nكل الستيكرات: ${db.count()}`);
    }
    case '/stickerrename': {
      // /stickerrename الاسم (أو - علشان تشيل الاسم) ← وبعدها يبعت الستيكر
      const name = arg.trim();
      if (!name) return say(who.jid, T.stickerRenameHow);
      waitSticker(who, 'rename', { name });
      return say(who.jid, name === '-' ? T.stickerUnnameSend : fill(T.stickerRenameSend, { name }));
    }
    case '/soundrename':
      // وبعدها يبعت الستيكر، وبعدها الفويس أو الصوت الجديد
      waitSticker(who, 'sound');
      return say(who.jid, T.soundSend);
    case '/packtest': return packTest(who);
    case '/stickerpack': {
      const on = { on: true, off: false }[arg.toLowerCase()];
      if (on !== undefined) db.setSetting('packs', on);
      return adminAct(who, 'settings');
    }
    case '/clean': {
      const on = { on: true, off: false }[arg.toLowerCase()];
      if (on !== undefined) db.setSetting('cleanMenus', on);
      return say(who.jid, cleanOn() ? T.cleanOn : T.cleanOff);
    }
    case '/stickername': {
      if (!arg) {
        return say(
          who.jid,
          `🏷 اللي بيظهر تحت الستيكر دلوقتي: *${stickerName()}* • ID رقم الستيكر\n\n` +
            'علشان تغيّره ابعت: /stickername الاسم الجديد',
        );
      }
      db.setSetting('label', arg.slice(0, 100));
      return say(who.jid, `✅ من دلوقتي الستيكرات هيظهر تحتها: *${stickerName()}* • اسم الباكج`);
    }
    case '/buttons': {
      if (arg.toLowerCase() === 'test') return testModes(who);
      const wanted = toMode(arg);
      if (!wanted) {
        return say(
          who.jid,
          `🔘 الاختيارات دلوقتي: *${MODE_NAMES[buttonsMode()]}*\n\n` +
            '/buttons test ← يجرّب كل الأشكال على موبايلك\n' +
            '/buttons poll ← تصويت (بيظهر على كل الموبايلات)\n' +
            '/buttons on ← أزرار\n' +
            '/buttons list ← قائمة\n' +
            '/buttons off ← أرقام',
        );
      }
      db.setSetting('buttons', wanted);
      await say(who.jid, `✅ الاختيارات بقت: *${MODE_NAMES[wanted]}*`);
      return showWelcome(who);
    }
    default:
      return say(
        who.jid,
        '🛠 *أوامر الأدمن:*\n' +
          'ابعت أي رسالة ← هيظهرلك اختيار «لوحة الأدمن»\n' +
          '/addpack اسم، اسم تاني\n/delpack اسم\n/packrename القديم = الجديد ← يغيّر اسم باكج\n/packs\n' +
          '/stickerrename الاسم ← يسمّي ستيكر (ابعت بعدها الستيكر)\n' +
          '/soundrename ← يغيّر صوت ستيكر (ابعت بعدها الستيكر، وبعده الفويس الجديد)\n' +
          '/buttons ← شكل الاختيارات (تصويت، أزرار، قائمة، أرقام)\n' +
          '/stickername الاسم ← اللي بيظهر تحت الستيكر\n' +
          '/stickerpack on أو off ← المعرض يبعت باكدج واتساب ولا ستيكر ستيكر\n' +
          '/packtest ← لو الباكدج مش بيفتح أو من غير صوت: بيجرّب ويعرف المشكلة فين\n' +
          '/clean on أو off ← الاختيارات القديمة تتمسح ولا تفضل\n' +
          'امسح ← ابعت بعدها الستيكر اللي عايز تمسحه',
      );
  }
}

// ======================= استقبال الرسايل =======================
async function onVideo(who, media) {
  const caption = media.caption || '';
  const photo = photoWaiting(who.jid);
  // عايز صوت الفيديو بس: يتحط على صورة، أو مكان صوت ستيكر (/soundrename)
  const editing = editingSound(who);
  const soundOnly = photo?.soundNext || wantsSound(caption, Boolean(photo) || editing);
  if (pendingCount(who.jid) >= MAX_BATCH && !(soundOnly && editing)) return tooMany(who);
  const videos = (pendings.get(who.jid)?.items || []).filter((it) => it.kind === 'video').length;
  if (!soundOnly && videos >= MAX_VIDEOS) {
    await say(who.jid, fill(T.tooManyVideos, { n: MAX_VIDEOS }));
    return askPack(who);
  }
  const size = Number(media.fileLength || 0);
  if (size > MAX_MB * 1024 * 1024) {
    await say(who.jid, fill(T.tooBig, { mb: MAX_MB }));
    return askPack(who);
  }
  const buf = await downloadMediaMessage(media.msg, 'buffer', {}, { logger, reuploadRequest: sock.updateMediaMessage });
  const path = join(TMP, `${randomUUID()}.video`);
  writeFileSync(path, buf);
  const info = await probe(path).catch(() => null);
  if (!info || (soundOnly ? !info.hasAudio : !info.hasVideo)) {
    rmSync(path, { force: true });
    await say(who.jid, soundOnly ? T.noAudio : T.noVideo);
    return askPack(who);
  }
  // فيديو من غير صوت (أو صوته ساكت): صورته المتحركة بتستنى فويس يتحط عليها، زي الصورة
  const mute = !info.hasAudio || (await isSilent(path, parseCaption(caption, soundOnly ? VOICE_MAX : MAX_SECONDS)).catch(() => false));
  if (mute && soundOnly) {
    rmSync(path, { force: true });
    await say(who.jid, T.silent);
    return askPack(who);
  }
  if (mute) return muteVideo(who, path, caption, media.msg);
  const v = { path, caption, msg: media.msg, at: Date.now() };
  if (soundOnly) return takeSound(who, v);
  if (photo && !photo.noAsk && !openVideoAsk(who.jid)) {
    // فيه صورة مستنية صوت، وما كتبش «صوت» تحت الفيديو: نسأله يعمل بيه إيه
    videoAsks.set(who.jid, v);
    photo.at = Date.now(); // الصورة تفضل مستنياه لحد ما يرد
    return askVideoUse(who);
  }
  return addVideo(who, v);
}

// فيديو من غير صوت: بنعمل صورته المتحركة، وبتستنى الفويس (أو صوت فيديو تاني)
async function muteVideo(who, path, caption, msg) {
  const webp = join(TMP, `${randomUUID()}.webp`);
  try {
    await enqueue(() => videoPicture(path, webp, parseCaption(caption)));
  } catch (e) {
    rmSync(webp, { force: true });
    console.error('❌ video picture failed:', e.message);
    await say(who.jid, T.failed);
    return askPack(who);
  } finally {
    rmSync(path, { force: true });
  }
  const h = freshHalf(who.jid);
  if (h.image) rmSync(h.image, { force: true });
  Object.assign(h, { image: webp, video: true, noAsk: false, soundNext: false });
  soundEdits.delete(who.jid);
  return joinHalves(who, h, msg);
}

// ستيكر من الفيديو نفسه
async function addVideo(who, v) {
  await addPending(who, { kind: 'video', path: v.path, ...parseCaption(v.caption) }, v.msg);
  return askPack(who);
}

// صوت الفيديو بس: كأنه بعت فويس
async function takeSound(who, v, edit = editingSound(who)) {
  const make = (out) => videoSound(v.path, out, parseCaption(v.caption, VOICE_MAX));
  try {
    return await (edit ? replaceSound(who, make) : putOnPhoto(who, make, v.msg, true));
  } finally {
    rmSync(v.path, { force: true });
  }
}

// بعت فيديو وفيه صورة مستنية صوت، ومش عارفين عايز صوته ولا ستيكر منه
const videoAsks = new Map(); // jid -> { path, caption, msg, at, done? }
function dropVideoAsk(jid) {
  const v = videoAsks.get(jid);
  if (v) rmSync(v.path, { force: true });
  videoAsks.delete(jid);
}
function openVideoAsk(jid) {
  const v = videoAsks.get(jid);
  if (v && Date.now() - v.at > HALF_MS) dropVideoAsk(jid);
  return videoAsks.get(jid);
}
// السؤال Reply على الفيديو نفسه، وتحته الاختيارات (زي سؤال الباكج)
async function askVideoUse(who) {
  await replyOn(who.jid, videoAsks.get(who.jid).msg, T.videoUse);
  return menu(who, T.videoUsePick, [
    { id: 'vs:on', title: B.soundOnPhoto },
    { id: 'vs:own', title: B.videoItself },
  ]);
}
async function useVideo(who, how) {
  const v = videoAsks.get(who.jid);
  if (!v) return say(who.jid, T.videoGone);
  videoAsks.delete(who.jid);
  menus.delete(who.jid);
  if (halves.has(who.jid)) halves.get(who.jid).at = Date.now(); // رد متأخر: الصورة لسه موجودة، فتتحسب
  if (how === 'on') await takeSound(who, v, false); // على الصورة، مش مكان صوت ستيكر
  else {
    const photo = photoWaiting(who.jid);
    if (photo) photo.noAsk = true; // باقي الفيديوهات ستيكرات على طول، من غير ما نسأله على كل واحد
    await addVideo(who, v);
  }
  if (v.done && pendingCount(who.jid)) return packNow(who); // كان كتب «تمام» قبل ما يرد
}

// حد بعت ستيكر (بصوت أو من غير): بيتضاف للمعرض زي ما هو
async function onSticker(who, msg, sticker) {
  if (sticker.isLottie || (sticker.mimetype && !sticker.mimetype.includes('webp'))) {
    await say(who.jid, T.stickerUnsupported);
    return askPack(who);
  }
  const audio = soundOf(sticker);
  const wait = stickerWaiting(who);
  if (wait) return useSentSticker(who, msg, audio, wait); // الأدمن بعت الستيكر اللي عايز يمسحه أو يغيّره
  if (pendingCount(who.jid) >= MAX_BATCH) return tooMany(who);
  if (!audio) {
    // الستيكرات اللي من غير صوت ما بتتضافش للمعرض. بس لو هو من باكدج بعتناه بنرد عليه بصوته
    if (!(await silentFromPack(who, msg))) await say(who.jid, T.needSound);
    return askPack(who);
  }
  const base = join(TMP, randomUUID());
  // imported: ستيكر صوت اتبعتله جاهز. بياخد رقم وبيتنشر ويتبعتله زي اللي بيعمله من فيديو
  const item = { kind: 'sticker', webp: `${base}.webp`, fresh: true, imported: true };
  try {
    const webp = await downloadMediaMessage(msg, 'buffer', {}, { logger, reuploadRequest: sock.updateMediaMessage });
    item.animated = webpInfo(webp).animated; // وكمان بيتأكد إنه WebP فعلاً
    writeFileSync(item.webp, webp);
    if (audio) {
      const sound = await downloadSound(audio);
      const test = heardIn.get(who.jid);
      if (test?.sounds.has(sha256(sound))) {
        rmSync(item.webp, { force: true });
        await say(who.jid, T.packTestHeard); // ستيكر من /packtest، مش جديد
        return packTestAnswer(who, test.step, 'ok');
      }
      // موجود قبل كده؟
      const same = findSticker(webp, sound);
      if (same) {
        rmSync(item.webp, { force: true });
        // موجود في المعرض: ممكن صوته ما اشتغلش عنده (من باكدج مثلاً)، فنبعتهوله لوحده بصوته كله
        await sendWithSound(who, same);
        return askPack(who);
      }
      item.ogg = `${base}.ogg`;
      Object.assign(item, await importSound(sound, item.ogg, {
        mimetype: audio.mimetype,
        seconds: audio.seconds,
        waveform: audio.waveform,
      }));
    }
  } catch (e) {
    for (const f of [item.webp, item.ogg]) if (f) rmSync(f, { force: true });
    console.error('❌ sticker failed:', e.message);
    await say(who.jid, e.code === 'SILENT' ? T.silent : audio ? T.soundFailed : T.failed);
    return askPack(who);
  }
  await addPending(who, item, msg);
  await askPack(who);
}

// الأدمن قال «امسح» أو /stickerrename أو /soundrename: مستنيين يبعت الستيكر نفسه
const stickerWaits = new Map(); // jid -> { what: 'delete' | 'rename' | 'sound', name?, at }
function stickerWaiting(who) {
  const w = stickerWaits.get(who.jid);
  if (w && Date.now() - w.at > HALF_MS) stickerWaits.delete(who.jid);
  return who.admin ? stickerWaits.get(who.jid) : null;
}
function waitSticker(who, what, extra = {}) {
  soundEdits.delete(who.jid);
  stickerWaits.set(who.jid, { what, ...extra, at: Date.now() });
}
async function useSentSticker(who, msg, audio, wait) {
  let s;
  try {
    const webp = await downloadMediaMessage(msg, 'buffer', {}, { logger, reuploadRequest: sock.updateMediaMessage });
    s = findSticker(webp, audio ? await downloadSound(audio) : null, true);
  } catch (e) {
    console.error('❌ sticker failed:', e.message);
  }
  if (!s) {
    wait.at = Date.now(); // لسه مستنيين: يبعت واحد تاني
    return replyOn(who.jid, msg, T.unknownSticker);
  }
  stickerWaits.delete(who.jid);
  if (wait.what === 'delete') return askDelete(who, s.id, msg);
  if (wait.what === 'sound') {
    soundEdits.set(who.jid, { id: s.id, at: Date.now() });
    return replyOn(who.jid, msg, T.soundAsk);
  }
  if (wait.name === '-') delete s.name;
  else s.name = wait.name.slice(0, 60);
  db.save();
  await deliver(who.jid, s).catch((e) => console.error('❌', e.message));
  return say(who.jid, s.name ? fill(T.stickerRenamed, { name: s.name }) : T.stickerUnnamed);
}

// ---------- صورة + فويس = ستيكر صوت
// الاتنين ممكن ييجوا بأي ترتيب، وبيتقابلوا لو بينهم أقل من 10 دقايق
const halves = new Map(); // jid -> { image?: webpPath, voice?: { ogg, seconds, waveform }, at }
const soundEdits = new Map(); // jid الأدمن -> { id, at }: مستني الصوت الجديد لستيكر
const HALF_MS = 10 * 60 * 1000;
function dropHalf(jid) {
  const h = halves.get(jid);
  for (const f of [h?.image, h?.voice?.ogg]) if (f) rmSync(f, { force: true });
  halves.delete(jid);
}
function freshHalf(jid) {
  const h = halves.get(jid);
  if (h && Date.now() - h.at > HALF_MS) dropHalf(jid);
  return halves.get(jid) || { at: Date.now() };
}
// الصورة اللي مستنية صوت (أو null)
function photoWaiting(jid) {
  const h = freshHalf(jid);
  return h.image ? h : null;
}
// /soundrename: الأدمن هيبعت الصوت الجديد لستيكر؟
function editingSound(who) {
  const edit = soundEdits.get(who.jid);
  if (edit && Date.now() - edit.at > HALF_MS) soundEdits.delete(who.jid);
  return who.admin && soundEdits.has(who.jid);
}
async function joinHalves(who, h, msg) {
  if (!h.image || !h.voice) {
    h.at = Date.now();
    halves.set(who.jid, h);
    return say(who.jid, h.image ? (h.video ? T.needVoiceVideo : T.needVoice) : h.voice.fromVideo ? T.needImageVideo : T.needImage);
  }
  halves.delete(who.jid);
  await addPending(who, {
    kind: 'sticker',
    webp: h.image,
    ogg: h.voice.ogg,
    seconds: h.voice.seconds,
    waveform: h.voice.waveform,
    animated: Boolean(h.video), // فيديو من غير صوت: الصورة متحركة
    fresh: true, // اتعمل دلوقتي من صورة + فويس، فبيتبعتله زي ستيكر الفيديو
  }, msg);
  console.log(`🖼🎤 ${who.name}: ${h.video ? 'فيديو من غير صوت' : 'صورة'} + فويس = ستيكر صوت`);
  // لو كان فيه فيديو لسه بنسأله عليه: الصورة خدت صوتها خلاص، فالفيديو يبقى ستيكر لوحده
  const v = openVideoAsk(who.jid);
  if (v) {
    videoAsks.delete(who.jid);
    menus.delete(who.jid);
    return addVideo(who, v);
  }
  return askPack(who);
}

async function onImage(who, msg) {
  if (pendingCount(who.jid) >= MAX_BATCH) return tooMany(who);
  const base = join(TMP, randomUUID());
  try {
    const buf = await downloadMediaMessage(msg, 'buffer', {}, { logger, reuploadRequest: sock.updateMediaMessage });
    writeFileSync(`${base}.img`, buf);
    await makeStillWebp(`${base}.img`, `${base}.webp`);
  } catch (e) {
    rmSync(`${base}.webp`, { force: true });
    console.error('❌ image failed:', e.message);
    return say(who.jid, T.imageFailed);
  } finally {
    rmSync(`${base}.img`, { force: true });
  }
  const h = freshHalf(who.jid);
  if (h.image) rmSync(h.image, { force: true }); // صورة جديدة مكان القديمة
  Object.assign(h, { image: `${base}.webp`, video: false, noAsk: false, soundNext: false });
  soundEdits.delete(who.jid); // الصوت الجاي للصورة دي، مش مكان صوت ستيكر من المعرض
  return joinHalves(who, h, msg);
}

async function onAudio(who, audio, msg) {
  const make = async (out) => importSound(await downloadSound(audio), out, {
    mimetype: audio.mimetype,
    seconds: audio.seconds,
    waveform: audio.waveform,
    maxSeconds: VOICE_MAX,
  });
  if (editingSound(who)) return replaceSound(who, make);
  if (pendingCount(who.jid) >= MAX_BATCH) return tooMany(who);
  return putOnPhoto(who, make, msg);
}

// الصوت (من فويس أو من فيديو) يتحط على الصورة اللي مستنياه، أو يستنى هو الصورة
// make(out): بتكتب الصوت في ملف وترجّع { seconds, waveform }
async function putOnPhoto(who, make, msg, fromVideo = false) {
  const ogg = join(TMP, `${randomUUID()}.ogg`);
  let info;
  try {
    info = await make(ogg);
  } catch (e) {
    rmSync(ogg, { force: true });
    console.error('❌ voice failed:', e.message);
    return say(who.jid, e.code === 'SILENT' ? T.silent : fromVideo ? T.videoSoundFailed : T.soundFailed);
  }
  const h = freshHalf(who.jid);
  if (h.voice) rmSync(h.voice.ogg, { force: true });
  h.voice = { ogg, ...info, fromVideo };
  return joinHalves(who, h, msg);
}

// /soundrename: الصوت الجديد وصل، يتحط مكان صوت الستيكر
async function replaceSound(who, make) {
  const { id } = soundEdits.get(who.jid);
  soundEdits.delete(who.jid);
  const s = db.get(id);
  if (!s) return say(who.jid, T.notFound);
  const tmp = join(TMP, `${randomUUID()}.ogg`);
  try {
    const info = await make(tmp);
    renameSync(tmp, db.file(s.id, 'ogg'));
    Object.assign(s, { seconds: info.seconds, waveform: info.waveform, soundSha: sha256(readFileSync(db.file(s.id, 'ogg'))) });
    delete s.sound;
    quiet.delete(s.id);
    db.save();
  } catch (e) {
    rmSync(tmp, { force: true });
    console.error('❌ sound replace failed:', e.message);
    return say(who.jid, e.code === 'SILENT' ? T.silent : T.soundFailed);
  }
  console.log(`🔁 صوت الستيكر ${db.num(s)} اتغيّر`);
  await deliver(who.jid, s).catch((e) => console.error('❌', e.message));
  return say(who.jid, T.soundChanged);
}

async function downloadSound(audio) {
  const parts = [];
  for await (const part of await downloadContentFromMessage(audio, 'audio')) parts.push(part);
  return Buffer.concat(parts);
}

// أرقام الستيكرات اللي في الكلام: «7» أو «ID 7» أو «رقم 3 و 7 من غير صوت». أي كلام تاني = []
// «ستيكراتي»: بيوصله كل ستيكر عمله بصوته (من 2 وطالع في باكدج)
async function myStickers(who) {
  const mine = db.stickers().filter((s) => isOwner(s, who) && hasSound(s));
  if (!mine.length) return say(who.jid, T.myStickersEmpty);
  await clearMenu(who.jid);
  await say(who.jid, fill(T.myStickers, { n: mine.length }));
  const packs = await sendStickers(who, mine, { name: who.name });
  return underPacks(who, packs, T.allShown, [{ id: 'gal', title: B.galleryShort }, { id: 'home', title: B.home }]);
}

async function onText(who, raw) {
  const text = toAsciiDigits(raw).trim();

  if (/^(?:امسح|مسح|احذف|delete)(?:\s+(?:ستيكر|sticker))?$/i.test(text)) {
    if (!who.admin) return say(who.jid, T.noDelete);
    return adminAct(who, 'delq', 'all');
  }
  if (/^(ستيكراتي|my stickers)$/i.test(text)) return myStickers(who);
  if (who.admin && text.startsWith('/')) return adminCommand(who, text);

  // كتب «صوت» لوحدها: نسي يكتبها تحت الفيديو، أو لسه هيبعت الفيديو
  if (wantsSound(text)) {
    if (openVideoAsk(who.jid)) return useVideo(who, 'on');
    const photo = photoWaiting(who.jid);
    if (photo) {
      Object.assign(photo, { soundNext: true, at: Date.now() });
      soundEdits.delete(who.jid);
      return say(who.jid, T.sendSoundVideo);
    }
  }

  // خلص بعت الفيديوهات: نسأله على الباكج
  if (/^(تمام|تم|خلاص|خلصت|done|ok|okay|اوك|أوك|اوكي|أوكي|👍)$/i.test(text)) {
    const v = openVideoAsk(who.jid);
    if (v) {
      v.done = true; // لسه فيه فيديو مش عارفين نعمل بيه إيه: نسأله عليه الأول
      return askVideoUse(who);
    }
    if (pendingCount(who.jid)) return packNow(who);
  }

  // رقم من القائمة، أو عدد الستيكرات اللي عايزها، أو اسم الزرار نفسه
  const current = menus.get(who.jid);
  const options = current?.options || [];
  const numbered = current ? current.numbered : buttonsMode() === 'off'; // الاختيارات قدامه بأرقام
  const n = /^\d+$/.test(text) ? Number(text) : 0;
  // «عايز كام ستيكر؟» وكتب العدد بدل ما يختار
  const [, src, at] = (!numbered && options.find((o) => o.id.startsWith('pn:'))?.id.split(':')) || [];
  if (n && src && n <= stickersOf(who, srcOf(src)).length - at) return act(who, `pn:${src}:${at}:${n}`);
  if (n && options[n - 1]) return act(who, options[n - 1].id);
  const byTitle = options.find((o) => plain(o.title) === plain(text));
  if (byTitle) return act(who, byTitle.id);
  if (/^(\+|➕|كمان|المزيد)$/.test(text)) {
    const more = options.find((o) => o.title.startsWith('➕'));
    if (more) return act(who, more.id);
  }
  if (/^(انهاء|إنهاء|خلاص|شكرا|شكراً|باي|bye)$/i.test(text)) return act(who, 'end');
  return showWelcome(who);
}

async function onMessage(msg) {
  if (!msg.message || msg.key.fromMe) return;
  const jid = msg.key.remoteJid;
  if (!jid || isJidGroup(jid) || isJidBroadcast(jid) || isJidNewsletter(jid)) return;

  const content = normalizeMessageContent(msg.message) || {};
  // رسايل النظام وريأكتات وكده: مالهاش رد
  // albumMessage: لما يبعت كذا فيديو أو صورة مع بعض، واتساب بيبعت رسالة «ألبوم» الأول من غير فيديو، والفيديوهات بتيجي بعدها
  const IGNORED = ['messageContextInfo', 'senderKeyDistributionMessage', 'protocolMessage', 'reactionMessage', 'keepInChatMessage', 'pinInChatMessage', 'albumMessage'];
  if (!Object.keys(content).some((k) => !IGNORED.includes(k))) return;
  const who = await identify(msg);
  rememberAdmin(who);
  const video = videoOf(content);
  const sticker = content.stickerMessage;
  const image = imageOf(content);
  const audio = content.audioMessage;
  const pack = content.stickerPackMessage;
  let choice = tappedChoice(content);
  if (content.pollUpdateMessage) {
    const v = await votedChoice(msg, content.pollUpdateMessage);
    if (v.known && !v.id) return; // شال صوته أو اختار حاجة مش موجودة
    choice = v.known ? { id: v.id } : { id: null, unknownVote: true };
  }
  const text = content.conversation || content.extendedTextMessage?.text || choice?.title || '';
  let what = text || '[رسالة]';
  if (video) what = '[فيديو]';
  else if (sticker) what = soundOf(sticker) ? '[ستيكر صوت]' : '[ستيكر]';
  else if (image) what = '[صورة]';
  else if (audio) what = audio.ptt ? '[فويس]' : '[صوت]';
  else if (pack) what = '[باكدج]';
  else if (choice?.id) what = `[اختار ${choice.id}]`;
  else if (choice?.unknownVote) what = '[تصويت]';
  console.log(`📩 ${who.name} (${who.number ? '+' + who.number : 'lid ' + who.lid}): ${what}`);

  try {
    if (video) await onVideo(who, { msg, caption: video.caption, fileLength: video.fileLength });
    else if (sticker) await onSticker(who, msg, sticker);
    else if (image) await onImage(who, msg);
    else if (audio) await onAudio(who, audio, msg);
    else if (pack) await onPack(who, pack);
    else if (choice?.id) await act(who, choice.id);
    else if (choice?.unknownVote) {
      // مش عارفين اختار إيه: نبعتله نفس الاختيارات بالأرقام
      await say(jid, T.voteFailed);
      const current = menus.get(jid);
      if (current?.options?.length) await sendText(who, '', current.options);
      else await showWelcome(who);
    }
    else if (text) await onText(who, text);
    else {
      // نوع رسالة البوت مش فاهمه: لو هو في نص إنشاء ستيكر ما نقطعهوش برسالة الترحيب
      console.log(`ℹ️ رسالة من نوع مش معروف: ${Object.keys(content).join(', ')}`);
      if (!pendingCount(jid) && !askTimers.has(jid)) await showWelcome(who);
    }
  } catch (e) {
    console.error('❌ error:', e);
    await say(jid, T.failed).catch(() => {});
  }
}

function imageOf(content) {
  const doc = content.documentMessage;
  return content.imageMessage || (doc?.mimetype?.startsWith('image/') && !doc.mimetype.includes('gif') ? doc : null);
}

function videoOf(content) {
  const doc = content.documentMessage;
  return content.videoMessage || content.ptvMessage || (doc?.mimetype?.startsWith('video/') ? doc : null);
}

// رسالة وصلت والبوت مقفول (اللاب كان مقفول مثلاً): بنرد عليها لو مش قديمة أوي
function isRecent(m) {
  const t = m.messageTimestamp;
  const sec = typeof t === 'object' && t?.toNumber ? t.toNumber() : Number(t);
  return sec > 0 && Date.now() / 1000 - sec < OFFLINE_HOURS * 3600;
}

// ======================= الاتصال =======================
let pairingRequested = false;

async function start() {
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  const { version } = await fetchLatestBaileysVersion().catch(() => ({}));
  sock = makeWASocket({
    auth: state,
    version,
    logger,
    browser: Browsers.windows('Chrome'),
    markOnlineOnConnect: false,
    syncFullHistory: false,
    getMessage: async (key) => sent.get(key.id),
  });
  // كل ملف بيترفع بنقيس منه سرعة النت
  const upload = sock.waUploadToServer;
  sock.waUploadToServer = async (file, options) => {
    const { size } = statSync(file);
    const from = Date.now();
    const result = await upload(file, options);
    measureSpeed(size, Date.now() - from);
    return result;
  };
  sock.ev.on('creds.update', saveCreds);
  sock.ev.on('lid-mapping.update', ({ lid, pn }) => {
    if (lid && pn) pnCache.set(jidNormalizedUser(lid), jidNormalizedUser(pn).split('@')[0]);
  });

  sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    if (qr) {
      if (PAIR_NUMBER) {
        if (!pairingRequested) {
          pairingRequested = true;
          const code = await sock.requestPairingCode(PAIR_NUMBER);
          console.log(`\n🔑 كود الربط: ${code.match(/.{1,4}/g).join('-')}\n` +
            'في موبايل رقم البوت: واتساب ← الأجهزة المرتبطة ← ربط جهاز ← الربط برقم الهاتف بدلاً من ذلك ← اكتب الكود.\n');
        }
      } else {
        console.log(await QRCode.toString(qr, { type: 'terminal', small: true }));
        await QRCode.toFile('qr.png', qr, { width: 400 });
        console.log('📱 امسح الكود ده من موبايل رقم البوت: واتساب ← الأجهزة المرتبطة ← ربط جهاز');
        console.log('   (لو مش واضح افتح ملف qr.png اللي في نفس الفولدر)\n');
      }
    }
    if (connection === 'open') {
      pairingRequested = false;
      rmSync('qr.png', { force: true });
      console.log(`✅ البوت شغال على رقم ${jidNormalizedUser(sock.user.id).split('@')[0]}`);
      learnSpeed();
    }
    if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode;
      if (code === DisconnectReason.loggedOut) {
        // تسجيل الدخول القديم ما بقاش ينفع: بنمسحه، والمرة الجاية البوت يطلّع QR جديد
        rmSync(AUTH_DIR, { recursive: true, force: true });
        console.log('🚪 الرقم اتفصل من الأجهزة المرتبطة. شغّل البوت تاني (start.bat) وامسح الـ QR علشان تربطه من جديد.');
        process.exit(1);
      }
      console.log(`🔄 الاتصال وقع (${code ?? 'unknown'})، بحاول تاني...`);
      pairingRequested = false; // لو كود الربط خلص وقته، الاتصال الجاي يطلّع كود جديد
      setTimeout(start, 3000);
    }
  });

  sock.ev.on('messages.upsert', ({ messages, type }) => {
    for (const m of messages) {
      // notify = رسالة جديدة، append = رسالة وصلت والبوت كان مقفول
      if (type !== 'notify' && !(type === 'append' && isRecent(m))) continue;
      const jid = m.key?.remoteJid;
      if (!jid || m.key.fromMe || !m.message) continue;
      const c = normalizeMessageContent(m.message) || {};
      inOrder(jid, Boolean(videoOf(c) || c.stickerMessage || imageOf(c) || c.audioMessage), () => onMessage(m));
    }
  });
}

try {
  await checkFfmpeg();
} catch (e) {
  console.error(`❌ ${e.message}\nنزّل ffmpeg كامل (فيه libwebp و libopus) وتأكد إنه في الـ PATH.`);
  process.exit(1);
}
console.log(`🎧 ${BOT_NAME} بيبدأ... نسخة ${VERSION} (الأدمن: ${ADMINS.length ? ADMINS.join(', ') : 'مفيش'})`);
console.log(`🎞 المعرض فيه ${db.count()} ستيكر ${filesState()}`);
if (!PACKS_OK) console.log(T.packsBroken);
// علشان stop.bat يعرف يقفل البوت، وstart.bat ما يشغّلش اتنين مع بعض
writeFileSync('bot.pid', String(process.pid));
// غلطة في رسالة واحدة ما توقفش البوت كله
process.on('unhandledRejection', (e) => console.error('❌ error:', e));
process.on('uncaughtException', (e) => console.error('❌ error:', e));
findQuiet();
start();
