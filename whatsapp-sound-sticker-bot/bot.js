// بوت واتساب بيحوّل الفيديو لستيكر صوت ويعمل معرض للستيكرات.
// شغّال بطريقة Baileys (زي واتساب ويب): بتربط رقم البوت كجهاز مرتبط.

import makeWASocket, {
  Browsers,
  DisconnectReason,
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
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DB, MISC_ID, plain } from './db.js';
import { ALL_PACKS, B, T, fill } from './texts.js';
import { buildSoundSticker, checkFfmpeg, probe, sendSoundSticker } from './soundsticker.js';

// ======================= الإعدادات =======================
const BOT_NAME = process.env.BOT_NAME || 'ستيكر صوت';
const MAX_SECONDS = Math.min(10, Math.max(1, Number(process.env.MAX_SECONDS) || 6));
const MAX_MB = Number(process.env.MAX_MB) || 64;
const ADMINS = (process.env.ADMIN_NUMBERS || '').split(',').map((s) => s.replace(/\D/g, '')).filter(Boolean);
const PAIR_NUMBER = (process.env.PAIR_NUMBER || '').replace(/\D/g, '');
const DATA_DIR = process.env.DATA_DIR || './data';
const AUTH_DIR = process.env.AUTH_DIR || './auth';
const PAGE = 5; // كام ستيكر يتبعت في المرة الواحدة في المعرض
const PER_LIST = 7; // كام اختيار في القائمة الواحدة (+ السابق والتالي والرجوع = 10)

const db = new DB(DATA_DIR);
const TMP = join(DATA_DIR, 'tmp');
rmSync(TMP, { recursive: true, force: true });
mkdirSync(TMP, { recursive: true });

const logger = pino({ level: process.env.LOG_LEVEL || 'error' });
let sock;

// الأزرار: bot = أزرار (الطريقة الأولى)، biz = أزرار (الطريقة التانية)، off = أرقام
const BUTTON_MODES = ['bot', 'biz', 'off'];
const buttonsMode = () => {
  const m = db.setting('buttons', (process.env.BUTTONS || 'bot').toLowerCase());
  return BUTTON_MODES.includes(m) ? m : 'bot';
};

// ======================= أدوات =======================
const menus = new Map(); // jid -> { options: [{id, title}], step }
const pendings = new Map(); // jid -> الفيديو اللي مستني يختارله باكج
const busy = new Set();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let chain = Promise.resolve(); // تحويل فيديو واحد في المرة علشان الجهاز ما يتقلش
const enqueue = (fn) => {
  const p = chain.then(fn, fn);
  chain = p.catch(() => {});
  return p;
};

// آخر الرسايل اللي البوت بعتها، علشان لو موبايل حد طلب الرسالة تاني تتبعتله
const sent = new Map();
function keep(m) {
  if (!m?.key?.id || !m.message) return;
  sent.set(m.key.id, m.message);
  if (sent.size > 1000) sent.delete(sent.keys().next().value);
}

const say = async (jid, text) => keep(await sock.sendMessage(jid, { text }));

function toAsciiDigits(s) {
  return s.replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[۰-۹]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d));
}

function identify(msg) {
  const jid = msg.key.remoteJid;
  const alt = msg.key.remoteJidAlt;
  const digits = (j) => (j ? jidNormalizedUser(j).split('@')[0] : null);
  const number = digits([jid, alt].find((j) => isPnUser(j)));
  const lid = digits([jid, alt].find((j) => isLidUser(j)));
  return {
    jid,
    number,
    lid,
    owner: number || `lid:${lid}`,
    name: (msg.pushName || '').trim() || 'صديقي',
    admin: ADMINS.includes(number) || ADMINS.includes(lid),
  };
}

// "0:05-0:10 اسم الستيكر" -> { start: 5, duration: 5, title: 'اسم الستيكر' }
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
  const title = (m ? c.replace(m[0], '') : c).replace(/\s+/g, ' ').trim().slice(0, 40);
  return { start, duration, title };
}

function dropPending(jid) {
  const p = pendings.get(jid);
  if (p) rmSync(p.path, { force: true });
  pendings.delete(jid);
}

// ======================= القوائم والأزرار =======================
// العقدة اللي واتساب محتاجها علشان يعرض الأزرار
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

/**
 * يبعت رسالة ومعاها اختيارات:
 * 3 اختيارات أو أقل = أزرار، أكتر من كده = قائمة، ولو الأزرار مقفولة = أرقام.
 * options: [{ id, title, desc? }]
 */
async function menu(who, body, options, { step } = {}) {
  menus.set(who.jid, { options, step });
  const mode = buttonsMode();
  if (mode === 'off') {
    const lines = options.map((o, i) => `*${i + 1}.* ${o.title}${o.desc ? ` (${o.desc})` : ''}`);
    return say(who.jid, `${body}\n\n${lines.join('\n')}\n\n🔢 ابعت رقم الاختيار`);
  }
  const buttons = options.length <= 3
    ? options.map((o) => ({
        name: 'quick_reply',
        buttonParamsJson: JSON.stringify({ display_text: o.title, id: o.id }),
      }))
    : [{
        name: 'single_select',
        buttonParamsJson: JSON.stringify({
          title: B.openList,
          button_text: B.openList,
          sections: [{
            title: B.openList,
            rows: options.map((o) => ({ id: o.id, title: o.title, description: o.desc || '' })),
          }],
        }),
      }];
  const content = { interactiveMessage: { body: { text: body }, nativeFlowMessage: { messageVersion: 1, buttons } } };
  const m = generateWAMessageFromContent(who.jid, content, { userJid: sock.user?.id });
  await sock.relayMessage(who.jid, m.message, {
    messageId: m.key.id,
    additionalNodes: mode === 'biz' ? [BIZ_NODE] : [BIZ_NODE, BOT_NODE],
  });
  keep(m);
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

// ======================= الشاشات =======================
async function showWelcome(who) {
  await menu(who, fill(T.welcome, { name: who.name, bot: BOT_NAME }), [
    { id: 'gal', title: B.gallery },
    { id: 'new', title: B.create },
  ]);
}

async function showCreate(who) {
  await menu(who, fill(T.create, { max: MAX_SECONDS }), [{ id: 'home', title: B.home }], { step: 'create' });
}

async function showChoosePack(who, page = 0) {
  const items = db.packs().map((p) => ({ id: `go:${p.id}`, title: p.name }));
  await menu(who, T.choosePack, paged(items, page, 'gop', [{ id: 'cancel', title: B.cancel }]));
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
  await menu(who, T.gallery, paged(items, page, 'gal', [{ id: 'home', title: B.home }]));
}

async function showPack(who, pid, offset = 0) {
  const all = db.stickers(pid === 'all' ? undefined : pid);
  const nav = [{ id: 'gal', title: B.back }, { id: 'home', title: B.home }];
  if (!all.length) return menu(who, T.packEmpty, nav);
  if (offset >= all.length) offset = 0;

  const page = all.slice(offset, offset + PAGE);
  const packName = pid === 'all' ? ALL_PACKS : db.packName(pid);
  if (offset === 0) await say(who.jid, fill(T.packHeader, { pack: packName, count: all.length }));
  for (const s of page) {
    await deliver(who.jid, s);
    await sleep(700);
  }
  const lines = page.map((s) => {
    let line = `🆔 *${s.id}* ${s.title || ''}`.trim();
    if (pid === 'all') line += ` · ${db.packName(s.pack)}`;
    if (who.admin) line += `\n    👤 ${s.ownerName} +${s.ownerNumber}`;
    return line;
  });
  const left = all.length - offset - PAGE;
  if (left > 0) nav.unshift({ id: `pk:${pid}:${offset + PAGE}`, title: fill(B.more, { n: Math.min(PAGE, left) }) });
  await menu(who, fill(T.packFooter, { list: lines.join('\n') }), nav);
}

// يبعت ستيكر محفوظ
async function deliver(jid, s) {
  keep(await sendSoundSticker(sock, jid, {
    webp: readFileSync(db.file(s.id, 'webp')),
    ogg: readFileSync(db.file(s.id, 'ogg')),
    seconds: s.seconds,
    waveform: s.waveform,
  }));
}

// ======================= النشر =======================
async function publish(who, pid) {
  const pending = pendings.get(who.jid);
  if (!pending) {
    await say(who.jid, T.videoFirst);
    return showCreate(who);
  }
  pendings.delete(who.jid);
  menus.delete(who.jid);
  await say(who.jid, T.working);
  const id = db.nextStickerId();
  const outBase = join(db.files, String(id));
  try {
    const built = await enqueue(() =>
      buildSoundSticker(pending.path, {
        start: pending.start,
        duration: pending.duration,
        outBase,
        packName: BOT_NAME,
        publisher: db.packName(pid),
      }),
    );
    // يتنشر في المعرض الأول، وبعدها بس يوصل لصاحبه
    const sticker = db.addSticker({
      id,
      pack: pid,
      title: pending.title,
      owner: who.owner,
      ownerName: who.name,
      ownerNumber: who.number || who.lid,
      created: new Date().toISOString(),
      seconds: built.seconds,
      waveform: built.waveform,
    });
    console.log(`✅ ستيكر ${id} اتنشر في ${db.packName(pid)} من ${who.name}`);
    await deliver(who.jid, sticker);
    await menu(who, fill(T.published, { pack: db.packName(pid), id }), [
      { id: 'gal', title: B.galleryShort },
      { id: 'new', title: B.newSticker },
      { id: `del:${id}`, title: B.delete },
    ]);
  } catch (e) {
    rmSync(`${outBase}.webp`, { force: true });
    rmSync(`${outBase}.ogg`, { force: true });
    if (e.code === 'NO_AUDIO') return say(who.jid, T.noAudio);
    if (e.code === 'NO_VIDEO') return say(who.jid, T.noVideo);
    console.error('❌ build failed:', e.message);
    await say(who.jid, T.failed);
  } finally {
    rmSync(pending.path, { force: true });
  }
}

async function deleteSticker(who, id) {
  const s = db.get(id);
  if (!s) return say(who.jid, T.notFound);
  if (s.owner !== who.owner && !who.admin) return say(who.jid, T.notYours);
  db.deleteSticker(s.id);
  await say(who.jid, fill(T.deleted, { id: s.id }));
}

// كل زرار ليه id بيقول هو بيعمل إيه، فحتى الأزرار القديمة بتشتغل
async function act(who, id) {
  const [a, x, y] = String(id).split(':');
  switch (a) {
    case 'gal': return showGallery(who, Number(x) || 0);
    case 'new': return showCreate(who);
    case 'pk': return showPack(who, x === 'all' ? 'all' : Number(x), Number(y) || 0);
    case 'go': return publish(who, Number(x));
    case 'gop': return showChoosePack(who, Number(x) || 0);
    case 'cancel':
      dropPending(who.jid);
      await say(who.jid, T.cancelled);
      return showWelcome(who);
    case 'del': return deleteSticker(who, Number(x));
    default: return showWelcome(who);
  }
}

// ======================= الأدمن =======================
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
    case '/buttons': {
      const wanted = { on: 'bot', bot: 'bot', 1: 'bot', biz: 'biz', 2: 'biz', off: 'off', 0: 'off' }[arg.toLowerCase()];
      const names = { bot: 'أزرار (الطريقة الأولى)', biz: 'أزرار (الطريقة التانية)', off: 'أرقام' };
      if (!wanted) {
        return say(
          who.jid,
          `🔘 دلوقتي: *${names[buttonsMode()]}*\n\n` +
            '/buttons on ← أزرار (الطريقة الأولى)\n' +
            '/buttons biz ← أزرار (الطريقة التانية)\n' +
            '/buttons off ← أرقام بدل الأزرار',
        );
      }
      db.setSetting('buttons', wanted);
      await say(who.jid, `✅ بقت: *${names[wanted]}*`);
      return showWelcome(who);
    }
    default:
      return say(
        who.jid,
        '🛠 *أوامر الأدمن:*\n' +
          '/addpack اسم، اسم تاني\n/delpack اسم\n/renamepack القديم = الجديد\n/packs\n' +
          '/buttons on أو off ← الأزرار\n' +
          'امسح رقم ← تمسح أي ستيكر',
      );
  }
}

// ======================= استقبال الرسايل =======================
async function onVideo(who, media) {
  const size = Number(media.fileLength || 0);
  if (size > MAX_MB * 1024 * 1024) return say(who.jid, fill(T.tooBig, { mb: MAX_MB }));
  const buf = await downloadMediaMessage(media.msg, 'buffer', {}, { logger, reuploadRequest: sock.updateMediaMessage });
  const path = join(TMP, `${randomUUID()}.video`);
  writeFileSync(path, buf);
  const info = await probe(path).catch(() => null);
  if (!info?.hasVideo || !info.hasAudio) {
    rmSync(path, { force: true });
    return say(who.jid, info?.hasVideo ? T.noAudio : T.noVideo);
  }
  dropPending(who.jid);
  pendings.set(who.jid, { path, ...parseCaption(media.caption || '') });
  if (!db.packs().length) return publish(who, MISC_ID);
  await showChoosePack(who);
}

async function onText(who, raw) {
  const text = toAsciiDigits(raw).trim();

  if (/^(امسح|مسح|احذف)\s*(كل\s*)?بياناتي$|^delete my data$/i.test(text)) {
    dropPending(who.jid);
    const mine = db.byOwner(who.owner);
    for (const s of mine) db.deleteSticker(s.id);
    menus.delete(who.jid);
    return say(who.jid, fill(T.dataDeleted, { n: mine.length }));
  }
  const del = text.match(/^(?:امسح|مسح|احذف|delete)\s*#?\s*(\d+)$/i);
  if (del) return deleteSticker(who, Number(del[1]));
  if (/^(ستيكراتي|my stickers)$/i.test(text)) {
    const mine = db.byOwner(who.owner);
    if (!mine.length) return say(who.jid, T.myStickersEmpty);
    const list = mine.map((s) => `🆔 *${s.id}* ${s.title || ''} · ${db.packName(s.pack)}`).join('\n');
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
  if (current?.step === 'create') return showCreate(who);
  return showWelcome(who);
}

async function onMessage(msg) {
  if (!msg.message || msg.key.fromMe) return;
  const jid = msg.key.remoteJid;
  if (!jid || isJidGroup(jid) || isJidBroadcast(jid) || isJidNewsletter(jid)) return;

  const who = identify(msg);
  const content = normalizeMessageContent(msg.message) || {};
  const doc = content.documentMessage;
  const video =
    content.videoMessage || content.ptvMessage || (doc?.mimetype?.startsWith('video/') ? doc : null);
  const choice = tappedChoice(content);
  const text = content.conversation || content.extendedTextMessage?.text || choice?.title || '';
  const what = video ? '[فيديو]' : choice?.id ? `[زرار ${choice.id}]` : text || '[رسالة]';
  console.log(`📩 ${who.name} (${who.number ? '+' + who.number : 'lid ' + who.lid}): ${what}`);

  if (busy.has(jid)) return say(jid, T.busy);
  busy.add(jid);
  try {
    if (video) await onVideo(who, { msg, caption: video.caption, fileLength: video.fileLength });
    else if (choice?.id) await act(who, choice.id);
    else if (text) await onText(who, text);
    else await showWelcome(who);
  } catch (e) {
    console.error('❌ error:', e);
    await say(jid, T.failed).catch(() => {});
  } finally {
    busy.delete(jid);
  }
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
        console.log('🚪 الرقم اتفصل من الأجهزة المرتبطة. امسح فولدر auth وشغّل البوت تاني علشان تربطه من جديد.');
        process.exit(1);
      }
      console.log(`🔄 الاتصال وقع (${code ?? 'unknown'})، بحاول تاني...`);
      setTimeout(start, 3000);
    }
  });

  sock.ev.on('messages.upsert', ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const m of messages) onMessage(m);
  });
}

try {
  await checkFfmpeg();
} catch (e) {
  console.error(`❌ ${e.message}\nنزّل ffmpeg كامل (فيه libwebp و libopus) وتأكد إنه في الـ PATH.`);
  process.exit(1);
}
console.log(`🎧 ${BOT_NAME} بيبدأ... (الأدمن: ${ADMINS.length ? ADMINS.join(', ') : 'مفيش'})`);
start();
