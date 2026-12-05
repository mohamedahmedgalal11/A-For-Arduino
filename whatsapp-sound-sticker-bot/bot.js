// بوت واتساب بيحوّل الفيديو لستيكر صوت ويعمل معرض للستيكرات.
// شغّال بطريقة Baileys (زي واتساب ويب): بتربط رقم البوت كجهاز مرتبط.

import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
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
import { DB, MISC_ID } from './db.js';
import { ALL_PACKS, T, fill } from './texts.js';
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

const db = new DB(DATA_DIR);
const TMP = join(DATA_DIR, 'tmp');
rmSync(TMP, { recursive: true, force: true });
mkdirSync(TMP, { recursive: true });

const logger = pino({ level: process.env.LOG_LEVEL || 'error' });
let sock;

// ======================= أدوات =======================
const users = new Map(); // jid -> { step, ... }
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

function dropPending(state) {
  if (state?.pending?.path) rmSync(state.pending.path, { force: true });
}

// ======================= الشاشات =======================
async function showWelcome(who) {
  users.set(who.jid, { step: 'home' });
  await say(who.jid, fill(T.welcome, { name: who.name, bot: BOT_NAME }));
}

async function showCreate(who) {
  users.set(who.jid, { step: 'create' });
  await say(who.jid, fill(T.create, { max: MAX_SECONDS }));
}

async function showChoosePack(who, pending) {
  const packs = db.packs();
  users.set(who.jid, { step: 'choose', pending, menu: packs.map((p) => p.id) });
  const list = packs.map((p, i) => `*${i + 1}.* ${p.name}`).join('\n');
  await say(who.jid, fill(T.choosePack, { list }));
}

async function showGallery(who) {
  if (!db.count()) {
    users.set(who.jid, { step: 'home' });
    return say(who.jid, T.noPacks);
  }
  const menu = [{ id: 'all', name: ALL_PACKS }, ...db.menuPacks()];
  users.set(who.jid, { step: 'gallery', menu: menu.map((p) => p.id) });
  const list = menu
    .map((p, i) => `*${i + 1}.* ${p.name} (${p.id === 'all' ? db.count() : db.count(p.id)})`)
    .join('\n');
  await say(who.jid, fill(T.gallery, { list }));
}

async function showPack(who, pid, offset = 0) {
  const all = db.stickers(pid === 'all' ? undefined : pid);
  const packName = pid === 'all' ? ALL_PACKS : db.packName(pid);
  users.set(who.jid, { step: 'pack', pid, offset: offset + PAGE });
  if (!all.length) return say(who.jid, T.packEmpty);

  const page = all.slice(offset, offset + PAGE);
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
  const more = left > 0 ? fill(T.packMore, { n: Math.min(PAGE, left) }) : '';
  await say(who.jid, fill(T.packFooter, { list: lines.join('\n'), more }));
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
async function publish(who, state, pid) {
  const { pending } = state;
  users.set(who.jid, { step: 'home' });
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
    await say(who.jid, fill(T.published, { pack: db.packName(pid), id }));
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
    default:
      return say(
        who.jid,
        '🛠 *أوامر الأدمن:*\n' +
          '/addpack اسم، اسم تاني\n/delpack اسم\n/renamepack القديم = الجديد\n/packs\n' +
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
  dropPending(users.get(who.jid));
  const pending = { path, ...parseCaption(media.caption || '') };
  if (!db.packs().length) {
    return publish(who, { pending }, MISC_ID);
  }
  await showChoosePack(who, pending);
}

async function onText(who, raw) {
  const text = toAsciiDigits(raw).trim();
  const state = users.get(who.jid) || { step: 'home' };

  if (/^(امسح|مسح|احذف)\s*(كل\s*)?بياناتي$|^delete my data$/i.test(text)) {
    dropPending(state);
    const mine = db.byOwner(who.owner);
    for (const s of mine) db.deleteSticker(s.id);
    users.delete(who.jid);
    return say(who.jid, fill(T.dataDeleted, { n: mine.length }));
  }
  const del = text.match(/^(?:امسح|مسح|احذف|delete)\s*#?\s*(\d+)$/i);
  if (del) {
    const s = db.get(Number(del[1]));
    if (!s) return say(who.jid, T.notFound);
    if (s.owner !== who.owner && !who.admin) return say(who.jid, T.notYours);
    db.deleteSticker(s.id);
    return say(who.jid, fill(T.deleted, { id: s.id }));
  }
  if (/^(ستيكراتي|my stickers)$/i.test(text)) {
    const mine = db.byOwner(who.owner);
    if (!mine.length) return say(who.jid, T.myStickersEmpty);
    const list = mine.map((s) => `🆔 *${s.id}* ${s.title || ''} · ${db.packName(s.pack)}`).join('\n');
    return say(who.jid, fill(T.myStickers, { list }));
  }
  if (who.admin && text.startsWith('/')) return adminCommand(who, text);

  const n = /^\d+$/.test(text) ? Number(text) : null;
  switch (state.step) {
    case 'choose':
      if (n === 0) {
        dropPending(state);
        await say(who.jid, T.cancelled);
        return showWelcome(who);
      }
      if (n && state.menu[n - 1] !== undefined) return publish(who, state, state.menu[n - 1]);
      return say(who.jid, T.pickNumber);
    case 'gallery':
      if (n === 0) return showWelcome(who);
      if (n && state.menu[n - 1] !== undefined) return showPack(who, state.menu[n - 1], 0);
      return say(who.jid, T.pickNumber);
    case 'pack':
      if (text === '+' || text === '➕' || /^(المزيد|كمان)$/.test(text)) return showPack(who, state.pid, state.offset);
      if (n === 0) return showGallery(who);
      return say(who.jid, T.pickNumber);
    case 'create':
      if (n === 0) return showWelcome(who);
      return showCreate(who);
    default:
      if (n === 1) return showGallery(who);
      if (n === 2) return showCreate(who);
      return showWelcome(who);
  }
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
  const text = content.conversation || content.extendedTextMessage?.text || '';
  console.log(`📩 ${who.name} (${who.number ? '+' + who.number : 'lid ' + who.lid}): ${video ? '[فيديو]' : text || '[رسالة]'}`);

  if (busy.has(jid)) return say(jid, T.busy);
  busy.add(jid);
  try {
    if (video) await onVideo(who, { msg, caption: video.caption, fileLength: video.fileLength });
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
