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
  useMultiFileAuthState,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import QRCode from 'qrcode';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DB, MISC_ID, plain } from './db.js';
import { ALL_PACKS, B, STICKER_LABEL, T, fill } from './texts.js';
import {
  buildSoundSticker, checkFfmpeg, fieldsOf, importSound, labelSticker, probe, rawPackOf, sendSoundSticker, soundOf, webpInfo,
} from './soundsticker.js';
import { PACK_MAX, STICKER_MAX_BYTES, makeStickerPack, packSupported, sendStickerPack } from './stickerpack.js';

// ======================= الإعدادات =======================
const VERSION = '15'; // بيظهر أول ما البوت يشتغل، علشان تتأكد إنك مشغّل آخر نسخة
const BOT_NAME = process.env.BOT_NAME || 'ستيكر صوت';
// الاسم الثابت اللي بيظهر تحت الستيكر في واتساب: «الاسم • اسم الباكج»
// بيتكتب في texts.js، ومحدش يقدر يغيّره غير الأدمن بأمر /stickername
const stickerName = () => db.setting('label', STICKER_LABEL);
const MAX_SECONDS = Math.min(10, Math.max(1, Number(process.env.MAX_SECONDS) || 6));
const MAX_MB = Number(process.env.MAX_MB) || 64;
const ADMINS = (process.env.ADMIN_NUMBERS || '').split(',').map((s) => s.replace(/\D/g, '')).filter(Boolean);
const PAIR_NUMBER = (process.env.PAIR_NUMBER || '').replace(/\D/g, '');
const DATA_DIR = process.env.DATA_DIR || './data';
const AUTH_DIR = process.env.AUTH_DIR || './auth';
const PAGE = 5; // كام ستيكر في المرة الواحدة في قوايم الأدمن
const GALLERY_PAGE = 20; // كام ستيكر بالصوت يتبعت لما حد يفتح باكج من المعرض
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
const menus = new Map(); // jid -> { options: [{id, title}] }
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
    admin: ADMINS.includes(number) || ADMINS.includes(lid),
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

const creatorLine = (s) => `👤 ${s.ownerName} · ${ownerPhone(s) ? `📞 +${ownerPhone(s)}` : B.hidden}`;
const dateOf = (s) => new Date(s.created).toLocaleDateString('en-GB', { day: 'numeric', month: 'numeric' });

// "0:05-0:10" -> { start: 5, duration: 5 }   (الكلام التاني مع الفيديو بيتجاهل: اسم الستيكر ثابت)
function parseCaption(caption = '') {
  const c = toAsciiDigits(caption);
  const toSec = (x) => x.split(':').reduce((acc, part) => acc * 60 + Number(part), 0);
  const m = c.match(/(\d+(?::\d{1,2})?(?:\.\d+)?)\s*[-–—]\s*(\d+(?::\d{1,2})?(?:\.\d+)?)/);
  let start = 0;
  let duration = MAX_SECONDS;
  if (m) {
    start = toSec(m[1]);
    const end = toSec(m[2]);
    if (end > start) duration = Math.min(MAX_SECONDS, end - start);
  }
  return { start, duration };
}

function dropPending(jid) {
  clearTimeout(askTimers.get(jid));
  askTimers.delete(jid);
  for (const it of pendings.get(jid)?.items || []) {
    for (const f of [it.path, it.webp, it.ogg]) if (f) rmSync(f, { force: true });
  }
  pendings.delete(jid);
}

function addPending(jid, item) {
  // حاجات قديمة ما اختارلهاش باكج (من أكتر من 10 دقايق) ما تتنشرش مع الجديدة
  if (Date.now() - (pendings.get(jid)?.at || 0) > 10 * 60 * 1000) dropPending(jid);
  const p = pendings.get(jid) || { items: [] };
  p.items.push(item);
  p.at = Date.now();
  pendings.set(jid, p);
}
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

async function sendText(who, body, options) {
  const lines = options.map((o, i) => `*${i + 1}.* ${o.title}${o.desc ? ` (${o.desc})` : ''}`);
  return say(who.jid, `${body ? `${body}\n\n` : ''}${lines.join('\n')}\n\n🔢 ابعت رقم الاختيار`);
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
  const m = await sock.sendMessage(who.jid, { poll: { name, values, selectableCount: 1 } });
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
  const m = generateWAMessageFromContent(who.jid, content, { userJid: sock.user?.id });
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
  const m = generateWAMessageFromContent(who.jid, content, { userJid: sock.user?.id });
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
  await ask(who, fill(T.create, { max: MAX_SECONDS }));
}

async function showChoosePack(who, page = 0) {
  const items = db.packs().map((p) => ({ id: `go:${p.id}`, title: p.name }));
  const n = pendingCount(who.jid);
  const body = n > 1 ? fill(T.choosePackMany, { n }) : T.choosePack;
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
  await showChoosePack(who);
}

async function showGallery(who, page = 0) {
  if (!db.count()) {
    return menu(who, T.noPacks, [{ id: 'new', title: B.create }, { id: 'home', title: B.home }]);
  }
  const count = (n) => fill(B.stickers, { n });
  const items = [
    { id: 'pk:all:0', title: ALL_PACKS, desc: count(db.count()) },
    ...db.menuPacks().map((p) => ({ id: `pk:${p.id}:0`, title: p.name, desc: count(db.count(p.id)) })),
  ];
  await menu(who, T.gallery, paged(items, page, 'gal', [{ id: 'home', title: B.home }, { id: 'end', title: B.finish }]));
}

// أول ما يفتح الباكج: الباكج كله باكدج واحد (يضيفهم مرة واحدة)، وتحته الستيكرات بالصوت.
// skipPack = من غير الباكدج (زرار «كمان» أو اختيارات قديمة)
// بيبعت ستيكرات الباكج كلها بالصوت (GALLERY_PAGE في المرة)، كل ستيكر مرة واحدة بس.
// لو الأدمن شغّل /stickerpack on: بيبعت باكدج واتساب واحد بداله (من غير صوت، ومن غير ما يكرر الستيكرات)
async function showPack(who, pid, offset = 0, skipPack = false) {
  const all = db.stickers(pid === 'all' ? undefined : pid);
  const nav = [{ id: 'gal', title: B.back }, { id: 'home', title: B.home }, { id: 'end', title: B.finish }];
  if (!all.length) return menu(who, T.packEmpty, nav);
  if (offset >= all.length) offset = 0;
  await clearMenu(who.jid);

  const packName = pid === 'all' ? ALL_PACKS : db.packName(pid);
  const packs = !who.admin && !skipPack && offset === 0 && packsOn() ? await sendAsPack(who, pid, all) : 0;
  if (packs) {
    return menu(who, fill(T.packSent, { pack: packName, count: all.length, what: packs > 1 ? T.thePacks : T.thePack }), nav);
  }
  if (who.admin) {
    // الأدمن: كل شخص لوحده (باكدج للي عامل كذا ستيكر، والستيكر للي عامل واحد)
    const groups = byCreator(all);
    if (offset >= groups.length) offset = 0;
    if (offset === 0) await say(who.jid, fill(T.admPackHeader, { pack: packName, count: all.length, people: groups.length }));
    await sendCreatorGroups(who, groups.slice(offset, offset + GROUPS_PAGE), pid === 'all' ? '' : packName);
    nav.unshift({ id: `adm:pick:${pid}:0`, title: B.delPick });
    const leftG = groups.length - offset - GROUPS_PAGE;
    if (leftG > 0) nav.unshift({ id: `pk1:${pid}:${offset + GROUPS_PAGE}`, title: fill(B.morePeople, { n: Math.min(GROUPS_PAGE, leftG) }) });
    return menu(who, leftG > 0 ? fill(T.morePeopleLeft, { n: leftG }) : T.allShown, nav);
  }
  const page = all.slice(offset, offset + GALLERY_PAGE);
  if (offset === 0) await say(who.jid, fill(T.packHeader, { pack: packName, count: all.length }));
  await sendStickers(who, page);
  const left = all.length - offset - GALLERY_PAGE;
  if (left > 0) nav.unshift({ id: `pk1:${pid}:${offset + GALLERY_PAGE}`, title: fill(B.more, { n: Math.min(GALLERY_PAGE, left) }) });
  await menu(who, left > 0 ? fill(T.moreLeft, { n: left }) : T.allShown, nav);
}

// ---------- الباكج كباكدج واتساب واحد (كل الستيكرات تتضاف بدوسة واحدة)
// الأساسي: مقفول، لأن الباكدج ما بيشيلش صوت
const packsOn = () => db.setting('stickerPacks', true) && PACKS_OK;
const PACKS_OK = packSupported();
const packCache = new Map(); // نفس الستيكرات = نفس الباكدج، مش بنرفعه تاني لمدة 12 ساعة
const PACK_CACHE_MS = 12 * 60 * 60 * 1000;

// أول إيموجي في اسم الباكج (😂 ميمز مصرية ← 😂)، علشان واتساب عايز إيموجي لكل ستيكر في الباكدج
const emojiOf = (name) => String(name || '').match(/\p{Extended_Pictographic}/u)?.[0] || '🔊';
const packSound = () => db.setting('packSound', true);

// الباكدج ما ينفعش يبقى فيه ستيكرات متحركة وثابتة مع بعض، ولا أكتر من PACK_MAX
function packParts(list) {
  const parts = [];
  for (const kind of [list.filter((s) => s.animated !== false), list.filter((s) => s.animated === false)]) {
    for (let i = 0; i < kind.length; i += PACK_MAX) parts.push(kind.slice(i, i + PACK_MAX));
  }
  return parts;
}

async function buildPack(name, publisher, list, opts = {}) {
  const sound = opts.sound ?? packSound();
  const key = JSON.stringify([stickerName(), name, publisher, sound, opts, list.map((s) => [s.id, db.num(s)])]);
  const hit = packCache.get(key);
  if (hit && Date.now() - hit.at < PACK_CACHE_MS) return hit.pack;
  const stickers = [];
  for (const s of list) {
    const hasSound = sound && s.sound !== false;
    const ogg = hasSound ? readFileSync(db.file(s.id, 'ogg')) : null;
    const webp = labelSticker(readFileSync(db.file(s.id, 'webp')), ogg, labelOf(s));
    if (webp.length > STICKER_MAX_BYTES) continue;
    stickers.push({
      webp,
      animated: s.animated !== false,
      emojis: [emojiOf(db.packName(s.pack))],
      ...(ogg && { ogg, waveform: Buffer.from(s.waveform || '', 'base64') }),
    });
  }
  const pack = await makeStickerPack(sock, { name, publisher, stickers, logger, sound, ...opts });
  packCache.set(key, { pack, at: Date.now() });
  return pack;
}

// يبعت الستيكرات دي باكدج (أو كذا باكدج لو متحركة وثابتة أو أكتر من 60). بيرجّع عدد الباكدجات
// name: اسم ثابت (ولو اتقسم بيتكتب جنبه 1، 2...) أو function بتاخد ستيكرات الباكدج وترجّع اسمه
async function sendPacks(who, list, name, publisher, opts) {
  const parts = packParts(list);
  for (let i = 0; i < parts.length; i++) {
    const title = typeof name === 'function' ? name(parts[i]) : `${name}${parts.length > 1 ? ` (${i + 1})` : ''}`;
    keep(await sendStickerPack(sock, who.jid, await buildPack(title.slice(0, 120), publisher, parts[i], opts)));
  }
  return parts.length;
}

// بيرجّع عدد الباكدجات اللي اتبعتت، ولو حصلت مشكلة بيرجّع 0 فبيتبعتوا واحد واحد
async function sendAsPack(who, pid, all) {
  const packName = pid === 'all' ? ALL_PACKS : db.packName(pid);
  try {
    const n = await sendPacks(who, all, `${stickerName()} • ${packName}`, packName);
    console.log(`📦 باكدج ${packName} (${all.length}) اتبعت لـ ${who.name}`);
    return n;
  } catch (e) {
    console.error('❌ الباكدج ما اتبعتش، هيتبعتوا واحد واحد:', e.message);
    return 0;
  }
}

// /packtest: نفس الستيكرات بكذا شكل، علشان نعرف أنهي شكل الموبايل بيعرض ستيكراته
const PACK_TESTS = [
  { n: 1, opts: { sound: false }, what: 'من غير صوت' },
  { n: 2, opts: { sound: true }, what: 'بالصوت' },
  { n: 3, opts: { sound: false, contentsJson: true }, what: 'من غير صوت + contents.json' },
  { n: 4, opts: { sound: false, tray: 'png', thumb: false }, what: 'من غير صوت + أيقونة png' },
  { n: 5, opts: { sound: true, contentsJson: true }, what: 'بالصوت + contents.json' },
];
async function packTest(who) {
  if (!PACKS_OK) return say(who.jid, T.packsBrokenCmd);
  const animated = db.stickers().filter((s) => s.animated !== false && s.sound !== false).slice(0, 3);
  const list = animated.length ? animated : db.stickers().slice(0, 3);
  if (!list.length) return say(who.jid, T.admEmpty);
  await say(who.jid, T.packTestIntro);
  for (const t of PACK_TESTS) {
    try {
      const pack = await buildPack(`${stickerName()} · تجربة ${t.n}`, t.what, list, t.opts);
      keep(await sendStickerPack(sock, who.jid, pack));
    } catch (e) {
      await say(who.jid, `❌ تجربة ${t.n} ما اتبعتتش: ${e.message}`);
    }
    await sleep(1000);
  }
  await say(who.jid, T.packTestAsk);
}

// اللي بيظهر لما حد يدوس على الستيكر: «Meedo GelGel Sound Sticker • ID 3»
const labelOf = (s) => ({ name: stickerName(), publisher: `ID ${db.num(s)}` });

const stickerInfo = (s) =>
  fill(T.stickerInfo, { n: db.num(s), pack: db.packName(s.pack), date: dateOf(s), creator: creatorLine(s) });

// يبعت ستيكرات، وللأدمن: تحت كل ستيكر رقمه واسم ورقم اللي عمله
async function sendStickers(who, list, { info = false } = {}) {
  if (info) await resolvePhones(list);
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

// ---------- للأدمن: الستيكرات متجمّعة حسب اللي عملها
// اللي عامل أكتر من ستيكر ← باكدج واحد فيه ستيكراته، وتحته اسمه ورقمه وأرقام ستيكراته
// اللي عامل ستيكر واحد ← الستيكر نفسه (بالصوت)، وتحته اسمه ورقمه
const GROUPS_PAGE = 8; // كام شخص في المرة
function byCreator(list) {
  const groups = new Map();
  for (const s of list) {
    const k = s.owner || s.ownerName || '?';
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(s);
  }
  return [...groups.values()];
}
const numsOf = (list) => list.map((s) => db.num(s)).sort((a, b) => a - b).join('، ');

async function sendCreatorGroups(who, groups, packLabel) {
  await resolvePhones(groups.flat());
  for (const g of groups) {
    const s0 = g[0];
    let sent = false;
    if (g.length > 1 && PACKS_OK) {
      try {
        // اسم الباكدج: اسمنا الثابت وجنبه أرقام الستيكرات، وتحته اسم اللي عملها
        await sendPacks(who, g, (part) => `${stickerName()} · 🆔 ${numsOf(part)}`, s0.ownerName || '؟');
        sent = true;
      } catch (e) {
        console.error('❌ باكدج الأدمن ما اتبعتش، هيتبعتوا واحد واحد:', e.message);
      }
    }
    if (!sent) {
      await sendStickers(who, g, { info: true });
      continue;
    }
    const packs = [...new Set(g.map((s) => db.packName(s.pack)))].join('، ');
    await say(who.jid, fill(T.creatorPack, { creator: creatorLine(s0), count: g.length, pack: packs, nums: numsOf(g) }));
    await sleep(700);
  }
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
async function publish(who, pid) {
  const pending = pendings.get(who.jid);
  if (!pending?.items.length) {
    await say(who.jid, T.videoFirst);
    return showCreate(who);
  }
  pendings.delete(who.jid);
  clearTimeout(askTimers.get(who.jid));
  askTimers.delete(who.jid);
  menus.delete(who.jid);
  const { items } = pending;
  await say(who.jid, items.length > 1 ? fill(T.workingMany, { n: items.length }) : T.working);
  const done = [];
  const made = []; // اللي اتعملوا من فيديو: دول بس اللي بيتبعتوا لصاحبهم
  for (const item of items) {
    const s = await addToGallery(who, pid, item);
    if (s) done.push(s);
    if (s && item.kind === 'video') made.push(s);
  }
  if (!done.length) return;
  // الستيكرات اللي هو بعتها عنده أصلاً، فمش بنرجّعهاله. اللي اتعملوا من فيديو بيوصلوله
  for (const s of made) {
    try {
      await deliver(who.jid, s);
    } catch (e) {
      console.error('❌ send failed:', e.message);
      await say(who.jid, T.sendFailed);
    }
    if (made.length > 1) await sleep(700);
  }
  const pack = db.packName(pid);
  const added = done.length - made.length;
  let body;
  if (!made.length) body = fill(done.length > 1 ? T.added : T.addedOne, { n: done.length, pack });
  else if (done.length > 1) body = fill(T.publishedMany, { n: done.length, pack });
  else body = fill(T.published, { pack });
  if (made.length && added) body += '\n' + fill(T.addedToo, { n: added });
  await menu(who, body, [
    { id: 'gal', title: B.galleryShort },
    { id: 'new', title: B.newSticker },
    { id: 'end', title: B.finish },
  ]);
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
  const n = db.num(s);
  db.deleteSticker(s.id);
  await say(who.jid, fill(T.deleted, { n }));
}

// كل زرار ليه id بيقول هو بيعمل إيه، فحتى الأزرار القديمة بتشتغل
async function act(who, id) {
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
    case 'pk': return showPack(who, x === 'all' ? 'all' : Number(x), Number(y) || 0);
    case 'pk1': return showPack(who, x === 'all' ? 'all' : Number(x), Number(y) || 0, true);
    case 'go': return publish(who, Number(x));
    case 'gop': return showChoosePack(who, Number(x) || 0);
    case 'cancel':
      dropPending(who.jid);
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

async function showAdmin(who) {
  await menu(who, fill(T.admPanel, { stickers: db.count(), people: owners(), packs: db.packs().length }), [
    { id: 'adm:list:0', title: B.admAll },
    { id: 'adm:pick:all:0', title: B.admDelete },
    { id: 'adm:wipe', title: B.admWipe },
    { id: 'adm:people', title: B.admPeople },
    { id: 'adm:packs', title: B.admPacks },
    { id: 'adm:settings', title: B.admSettings },
    { id: 'home', title: B.home },
  ]);
}

// كل الستيكرات: كل ستيكر بيتبعت، وفوقه رقمه والباكج والتاريخ واسم ورقم اللي عمله
async function showAllStickers(who, offset = 0) {
  const all = db.stickers();
  if (!all.length) return menu(who, T.admEmpty, [{ id: 'adm', title: B.admBack }, { id: 'home', title: B.home }]);
  const groups = byCreator(all);
  if (offset >= groups.length) offset = 0;
  if (offset === 0) await say(who.jid, fill(T.admList, { count: all.length, people: groups.length }));
  await sendCreatorGroups(who, groups.slice(offset, offset + GROUPS_PAGE), '');
  const left = groups.length - offset - GROUPS_PAGE;
  const options = [];
  if (left > 0) options.push({ id: `adm:list:${offset + GROUPS_PAGE}`, title: fill(B.morePeople, { n: Math.min(GROUPS_PAGE, left) }) });
  options.push({ id: 'adm:pick:all:0', title: B.delPick }, { id: 'adm', title: B.admBack });
  await menu(who, left > 0 ? fill(T.morePeopleLeft, { n: left }) : T.allShown, options);
}

// يختار ستيكر يمسحه (من الليستة، أو من الباكج اللي بيتفرج عليه)
async function pickDelete(who, src, offset = 0) {
  const all = db.stickers(src === 'all' || src === 'list' ? undefined : Number(src));
  if (!all.length) return menu(who, T.admEmpty, [{ id: 'adm', title: B.admBack }, { id: 'home', title: B.home }]);
  if (offset >= all.length) offset = 0;
  const page = all.slice(offset, offset + PAGE);
  await sendStickers(who, page, { info: true }); // كل ستيكر وتحته اسم ورقم اللي عمله
  const options = page.map((s) => ({ id: `adm:ask:${s.id}`, title: `🆔 ${db.num(s)} · ${s.ownerName}`.slice(0, 60) }));
  const left = all.length - offset - PAGE;
  if (left > 0) options.push({ id: `adm:pick:${src}:${offset + PAGE}`, title: fill(B.more, { n: Math.min(PAGE, left) }) });
  options.push({ id: 'adm', title: B.admBack });
  await menu(who, T.delPickQ, options);
}

async function askDelete(who, id) {
  const s = db.get(id);
  if (!s) return say(who.jid, T.notFound);
  await resolvePhones([s]);
  try {
    await deliver(who.jid, s); // علشان تسمعه قبل ما تمسحه
  } catch (e) {
    console.error(`❌ ستيكر ${s.id} ما اتبعتش:`, e.message);
  }
  await menu(who, fill(T.delAsk, { n: db.num(s), pack: db.packName(s.pack), creator: creatorLine(s) }), [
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
    case 'list': return showAllStickers(who, Number(p1) || 0);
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
    case 'packmode':
      db.setSetting('stickerPacks', !db.setting('stickerPacks', true));
      return adminAct(who, 'settings');
    case 'settings':
      return menu(who, fill(T.settings, {
        label: stickerName(),
        mode: MODE_NAMES[buttonsMode()],
        packs: !PACKS_OK ? T.packsBroken : packsOn() ? T.packsOn : T.packsOff,
      }), [
        { id: 'adm:packmode', title: packsOn() ? B.packsTurnOff : B.packsTurnOn },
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
    case '/packtest': return packTest(who);
    case '/packsound': {
      const on = { on: true, off: false }[arg.toLowerCase()];
      if (on !== undefined) db.setSetting('packSound', on);
      return say(who.jid, packSound() ? T.packSoundOn : T.packSoundOff);
    }
    case '/clean': {
      const on = { on: true, off: false }[arg.toLowerCase()];
      if (on !== undefined) db.setSetting('cleanMenus', on);
      return say(who.jid, cleanOn() ? T.cleanOn : T.cleanOff);
    }
    case '/stickerpack': {
      const on = { on: true, off: false }[arg.toLowerCase()];
      if (on !== undefined) db.setSetting('stickerPacks', on);
      return adminAct(who, 'settings');
    }
    case '/stickername': {
      if (!arg) {
        return say(
          who.jid,
          `🏷 اللي بيظهر تحت الستيكر دلوقتي: *${stickerName()}* • اسم الباكج\n\n` +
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
          '/addpack اسم، اسم تاني\n/delpack اسم\n/renamepack القديم = الجديد\n/packs\n' +
          '/buttons ← شكل الاختيارات (تصويت، أزرار، قائمة، أرقام)\n' +
          '/stickername الاسم ← اللي بيظهر تحت الستيكر\n' +
          '/stickerpack on أو off ← المعرض يبعت الباكج باكدج واحد ولا ستيكر ستيكر\n' +
          '/clean on أو off ← الاختيارات القديمة تتمسح ولا تفضل\n' +
          '/packtest ← يبعتلك نفس الستيكرات باكدجات بكذا شكل علشان تشوف أنهي بيظهر\n' +
          '/packsound on أو off ← الصوت جوه الباكدج\n' +
          'امسح رقم ← تمسح أي ستيكر',
      );
  }
}

// ======================= استقبال الرسايل =======================
async function onVideo(who, media) {
  if (pendingCount(who.jid) >= MAX_BATCH) return tooMany(who);
  const size = Number(media.fileLength || 0);
  if (size > MAX_MB * 1024 * 1024) {
    await say(who.jid, fill(T.tooBig, { mb: MAX_MB }));
    return askPack(who);
  }
  const buf = await downloadMediaMessage(media.msg, 'buffer', {}, { logger, reuploadRequest: sock.updateMediaMessage });
  const path = join(TMP, `${randomUUID()}.video`);
  writeFileSync(path, buf);
  const info = await probe(path).catch(() => null);
  if (!info?.hasVideo || !info.hasAudio) {
    rmSync(path, { force: true });
    await say(who.jid, info?.hasVideo ? T.noAudio : T.noVideo);
    return askPack(who);
  }
  addPending(who.jid, { kind: 'video', path, ...parseCaption(media.caption || '') });
  await askPack(who);
}

// حد بعت ستيكر (بصوت أو من غير): بيتضاف للمعرض زي ما هو
async function onSticker(who, msg, sticker) {
  if (pendingCount(who.jid) >= MAX_BATCH) return tooMany(who);
  if (sticker.isLottie || (sticker.mimetype && !sticker.mimetype.includes('webp'))) {
    await say(who.jid, T.stickerUnsupported);
    return askPack(who);
  }
  const audio = soundOf(sticker);
  if (!audio) {
    // المعرض للستيكرات اللي بصوت بس
    await say(who.jid, T.needSound);
    return askPack(who);
  }
  const base = join(TMP, randomUUID());
  const item = { kind: 'sticker', webp: `${base}.webp` };
  try {
    const webp = await downloadMediaMessage(msg, 'buffer', {}, { logger, reuploadRequest: sock.updateMediaMessage });
    item.animated = webpInfo(webp).animated; // وكمان بيتأكد إنه WebP فعلاً
    writeFileSync(item.webp, webp);
    if (audio) {
      const sound = await downloadSound(audio);
      const same = db.stickers().find((s) => soundShaOf(s) === sha256(sound));
      if (same) {
        rmSync(item.webp, { force: true });
        await say(who.jid, fill(T.alreadyThere, { n: db.num(same), pack: db.packName(same.pack) }));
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
    await say(who.jid, audio ? T.soundFailed : T.failed);
    return askPack(who);
  }
  addPending(who.jid, item);
  await askPack(who);
}

// الأدمن بعت باكدج ستيكرات: نقرا هو معمول إزاي (خصوصاً الصوت)، علشان نعمل باكدجاتنا زيه بالظبط
async function inspectPack(who, msg, p) {
  const lines = [`🔍 *باكدج:* ${p.name || '؟'} · ${p.publisher || ''}`, `📦 ${p.stickers?.length || 0} ستيكر · origin ${p.stickerPackOrigin ?? '-'}`];
  const raw = rawPackOf(p);
  const report = { name: p.name, publisher: p.publisher, origin: p.stickerPackOrigin, tray: p.trayIconFileName, stickers: [] };
  if (raw) {
    const top = fieldsOf(raw);
    report.topFields = [...new Set(top.map((f) => f.no))];
    for (const f of top.filter((x) => x.no === 4)) {
      const sub = fieldsOf(f.bytes);
      const str = (no) => sub.find((x) => x.no === no)?.bytes.toString();
      const st = { fileName: str(1), mimetype: str(6), fields: [...new Set(sub.map((x) => x.no))] };
      const audio = sub.find((x) => x.no === 8);
      if (audio) {
        const a = fieldsOf(audio.bytes);
        st.audio = {
          fileName: a.find((x) => x.no === 1)?.bytes.toString(),
          sha: a.find((x) => x.no === 2)?.bytes.length,
          mimetype: a.find((x) => x.no === 3)?.bytes.toString(),
          waveform: a.find((x) => x.no === 4)?.bytes.length,
          fields: a.map((x) => x.no),
        };
      }
      report.stickers.push(st);
    }
  }
  const withSound = report.stickers.filter((s) => s.audio);
  lines.push(`🔊 فيه صوت في: ${withSound.length} ستيكر`);
  if (withSound[0]) lines.push(`🎵 ${JSON.stringify(withSound[0].audio)}`);
  if (report.stickers[0]) lines.push(`🖼 ${JSON.stringify({ ...report.stickers[0], audio: undefined })}`);
  if (report.topFields) lines.push(`🧩 حقول: ${report.topFields.join(',')}`);
  try {
    const parts = [];
    for await (const part of await downloadContentFromMessage(p, 'sticker-pack')) parts.push(part);
    const zip = Buffer.concat(parts);
    const names = [];
    for (let i = zip.indexOf(0x50); i >= 0 && i < zip.length - 46; i = zip.indexOf(0x50, i + 1)) {
      if (zip.readUInt32LE(i) !== 0x02014b50) continue; // central directory
      names.push(zip.subarray(i + 46, i + 46 + zip.readUInt16LE(i + 28)).toString());
    }
    report.zip = names;
    const dir = join(DATA_DIR, 'debug');
    mkdirSync(dir, { recursive: true });
    const stamp = Date.now();
    writeFileSync(join(dir, `pack-${stamp}.zip`), zip);
    writeFileSync(join(dir, `pack-${stamp}.json`), JSON.stringify(report, null, 2));
    const exts = names.reduce((m, n) => ((m[n.split('.').pop()] = (m[n.split('.').pop()] || 0) + 1), m), {});
    lines.push(`🗂 جوه الـ zip: ${JSON.stringify(exts)}`);
    lines.push(`📄 ${names.slice(0, 4).join(' | ')}`);
    lines.push(`💾 اتحفظ في data/debug/pack-${stamp}.json`);
  } catch (e) {
    lines.push(`⚠️ ما قدرتش أنزّل الباكدج: ${e.message}`);
  }
  console.log('🔍 باكدج اتبعت:', JSON.stringify(report));
  await say(who.jid, lines.join('\n'));
}

async function downloadSound(audio) {
  const parts = [];
  for await (const part of await downloadContentFromMessage(audio, 'audio')) parts.push(part);
  return Buffer.concat(parts);
}

async function onText(who, raw) {
  const text = toAsciiDigits(raw).trim();

  const del = text.match(/^(?:امسح|مسح|احذف|delete)\s*#?\s*(\d+)$/i);
  if (del) {
    if (!who.admin) return say(who.jid, T.noDelete);
    const s = db.byNum(Number(del[1]));
    return s ? askDelete(who, s.id) : say(who.jid, T.notFound);
  }
  if (/^(ستيكراتي|my stickers)$/i.test(text)) {
    const mine = db.stickers().filter((s) => isOwner(s, who));
    if (!mine.length) return say(who.jid, T.myStickersEmpty);
    const list = mine.map((s) => `🆔 *${db.num(s)}* · ${db.packName(s.pack)}`).join('\n');
    return say(who.jid, fill(T.myStickers, { list }));
  }
  if (who.admin && text.startsWith('/')) return adminCommand(who, text);

  // رقم من القائمة، أو اسم الزرار نفسه
  const current = menus.get(who.jid);
  const options = current?.options || [];
  if (/^\d+$/.test(text) && options[Number(text) - 1]) return act(who, options[Number(text) - 1].id);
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
  const IGNORED = ['messageContextInfo', 'senderKeyDistributionMessage', 'protocolMessage', 'reactionMessage', 'keepInChatMessage', 'pinInChatMessage'];
  if (!Object.keys(content).some((k) => !IGNORED.includes(k))) return;
  const who = await identify(msg);
  const video = videoOf(content);
  const sticker = content.stickerMessage;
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
  else if (choice?.id) what = `[اختار ${choice.id}]`;
  else if (choice?.unknownVote) what = '[تصويت]';
  console.log(`📩 ${who.name} (${who.number ? '+' + who.number : 'lid ' + who.lid}): ${what}`);

  try {
    if (content.stickerPackMessage && who.admin) await inspectPack(who, msg, content.stickerPackMessage);
    else if (video) await onVideo(who, { msg, caption: video.caption, fileLength: video.fileLength });
    else if (sticker) await onSticker(who, msg, sticker);
    else if (choice?.id) await act(who, choice.id);
    else if (choice?.unknownVote) {
      // مش عارفين اختار إيه: نبعتله نفس الاختيارات بالأرقام
      await say(jid, T.voteFailed);
      const current = menus.get(jid);
      if (current?.options?.length) await sendText(who, '', current.options);
      else await showWelcome(who);
    }
    else if (text) await onText(who, text);
    else await showWelcome(who);
  } catch (e) {
    console.error('❌ error:', e);
    await say(jid, T.failed).catch(() => {});
  }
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
      inOrder(jid, Boolean(videoOf(c) || c.stickerMessage), () => onMessage(m));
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
// علشان stop.bat يعرف يقفل البوت، وstart.bat ما يشغّلش اتنين مع بعض
writeFileSync('bot.pid', String(process.pid));
// غلطة في رسالة واحدة ما توقفش البوت كله
process.on('unhandledRejection', (e) => console.error('❌ error:', e));
process.on('uncaughtException', (e) => console.error('❌ error:', e));
start();
