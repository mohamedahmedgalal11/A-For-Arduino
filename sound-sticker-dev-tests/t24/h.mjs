// WhatsApp mock for v24. Every pack the bot sends is checked the way a phone would open it: the bytes are read with the
// OFFICIAL message definitions (not the bot's own code), the file is decrypted, unzipped, and each picture and sound is
// compared with the files in the gallery.
import { mock } from 'node:test';
// one real second = 7 seconds for the bot: its timers and its clock both run faster
const T0 = Date.now(); const realNow = Date.now.bind(Date); Date.now = () => T0 + (realNow() - T0) * 7;
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createDecipheriv, createHash, createHmac, hkdfSync, randomBytes } from 'node:crypto';
import protobuf from 'protobufjs';
export const real = await import('@whiskeysockets/baileys');
const S = process.env.S;
const A = `${S}/assets`;
export const log = [];
export const sent = []; // { jid, message }: everything relayed, so tests can look at the raw bytes
export const stats = { packs: 0, inPacks: [], alone: [], cut: [], twice: 0, silentPacks: 0, problems: [] };
const problem = (m) => { stats.problems.push(m); log.push(['!!!!', `❌❌ ${m}`]); };
const official = protobuf.parse(readFileSync(`${S}/packs25/_wppconnect_wa-proto/package/WAProto.proto`, 'utf8').replace(/\brequired\b/g, 'optional'), { keepCase: true }).root.lookupType('waproto.Message');
export const officialDecode = (raw) => official.decode(raw);
export const officialEncode = (msg) => Buffer.from(official.encode(official.fromObject(msg)).finish());
export const sha = (b) => createHash('sha256').update(b).digest();
export const b64 = (b) => Buffer.from(b).toString('base64');
const uploads = new Map();
export const net = { quiet: readFileSync(`${S}/t24/quiet.ogg`), failPack: false, failAll: false, delay: 0, uploads: 0, bytes: 0, speed: Number(process.env.SPEED) || 0, asked: 0, times: [] };
// all uploads share the same line, like a home connection
let line = Promise.resolve();
const travel = async (bytes) => { if (!net.speed) return; net.busy = (net.busy || 0) + 1; const mine = line.then(() => new Promise((r) => setTimeout(r, 300 + (bytes / net.speed) * 1000))); line = mine; await mine; net.busy--; };
const ev = new EventEmitter();
const served = new Map(); // what "WhatsApp" gives back when the bot downloads media
export const serve = (buf) => { served.set(b64(sha(buf)), buf); return sha(buf); };
export let lastPoll = null;
function walk(buf, from, to, f) { for (let o = from; o + 8 <= to;) { const size = buf.readUInt32LE(o + 4); f(buf.toString('latin1', o, o + 4), buf.subarray(o + 8, o + 8 + size)); o += 8 + size + (size % 2); } }
export const exif = (webp) => { let out = {}; walk(webp, 12, webp.length, (id, d) => { if (id === 'EXIF') { const i = d.indexOf('{'); const j = d.lastIndexOf('}'); if (i >= 0) try { out = JSON.parse(d.toString('utf8', i, j + 1)); } catch { /* other apps */ } } }); return out; };
// what is drawn, whatever the label: the data of every frame, equal neighbours counted once
export const picOf = (webp) => {
  const frames = []; const still = createHash('md5'); let moving = false;
  walk(webp, 12, webp.length, (id, d) => {
    if (id === 'ANMF') { moving = true; const h = createHash('md5'); walk(d, 16, d.length, (i, x) => { if (/^(ALPH|VP8 |VP8L)$/.test(i)) h.update(x); }); frames.push(h.digest('hex')); } else if (/^(ALPH|VP8 |VP8L)$/.test(id)) still.update(d);
  });
  return moving ? frames.filter((x, i) => x !== frames[i - 1]).join() : still.digest('hex');
};
const framesOf = (webp) => { const out = []; walk(webp, 12, webp.length, (id, d) => { if (id === 'ANMF') { const h = createHash('md5'); walk(d, 16, d.length, (i, x) => { if (/^(ALPH|VP8 |VP8L)$/.test(i)) h.update(x); }); out.push({ pic: h.digest('hex'), ms: d.readUIntLE(12, 3) }); } }); return out; };
// the pack may hold the same sticker with fewer frames: every frame that is left is an original one, shown at its original moment
const lighterOf = (light, full) => { const a = framesOf(light); const b = framesOf(full); let i = 0; let ta = 0; let tb = 0; for (const f of a) { while (i < b.length && !(tb === ta && b[i].pic === f.pic)) tb += b[i++].ms; if (i === b.length) return false; ta += f.ms; } return a.length > 1 && ta === b.reduce((x, f) => x + f.ms, 0) && (a.length * 1000) / ta >= 4.99; };
// a picture from another app that is longer than 10 seconds or too heavy: its start, every frame an original one at its original moment
const startOf = (part, full) => { const a = framesOf(part); const b = framesOf(full); const total = b.reduce((x, f) => x + f.ms, 0); if (a.length < 2 || !(total > 10_000 || full.length > 499 * 1024)) return false; let i = 0; let ta = 0; let tb = 0; for (const f of a) { while (i < b.length && !(tb === ta && b[i].pic === f.pic)) tb += b[i++].ms; if (i === b.length) return false; ta += f.ms; } return ta <= 10_000 && ta > Math.min(total, 10_000) * 0.25; };
// ---- sounds: the pages of an Ogg file, checked with a checksum written here (bit by bit, not the bot's table)
const crcOf = (page) => { let c = 0; page.forEach((x, i) => { c ^= (i >= 22 && i < 26 ? 0 : x) << 24; for (let k = 0; k < 8; k++) c = c & 0x80000000 ? (c << 1) ^ 0x04c11db7 : c << 1; }); return c >>> 0; };
export function pagesOf(b) {
  const out = [];
  for (let o = 0; o < b.length;) {
    if (b.toString('latin1', o, o + 4) !== 'OggS') return [];
    const n = b[o + 26]; const size = 27 + n + b.subarray(o + 27, o + 27 + n).reduce((x, y) => x + y, 0); const p = b.subarray(o, o + size);
    out.push({ flags: p[5], at: Number(p.readBigInt64LE(6)), serial: p.readUInt32LE(14), no: p.readUInt32LE(18), ok: p.readUInt32LE(22) === crcOf(p), data: b64(p.subarray(26)) }); o += size;
  }
  return out;
}
export const secondsOf = (ogg) => (pagesOf(ogg).at(-1).at - 312) / 48000;
/** what the bot may do to a sound in a pack: 'same' file, 'copy' (another serial number), 'cut' (its first 30 seconds), or false */
export function howSame(a, full) {
  if (a.equals(full)) return 'same';
  const [x, y] = [pagesOf(a), pagesOf(full)];
  const fine = x.length > 2 && x.length <= y.length && x.every((p, i) => p.ok && p.no === i && p.serial === x[0].serial && p.data === y[i].data && p.at === y[i].at) && x.at(-1).flags & 4 && x.slice(0, -1).every((p) => !(p.flags & 4));
  if (!fine) return false;
  if (x.length === y.length) return x[0].serial !== y[0].serial && 'copy';
  const [now, was] = [secondsOf(a), secondsOf(full)];
  return was > 29.5 && now <= 29.5 && now > 24 && 'cut';
}
const label = (webp) => { const e = exif(webp); return `${e['sticker-pack-name']} • ${e['sticker-pack-publisher']}${e['sound-sha256'] ? ' 🔊' : ''}`; };
// v31: no ID on the label; the gallery id is hidden in 'meedo-sticker' → its place in the gallery
const idOf = (webp) => { const e = exif(webp); if (/\bID\b/.test(e['sticker-pack-publisher'] || '')) problem(`label still shows an ID: ${e['sticker-pack-publisher']}`); const k = e['meedo-sticker']; return k ? db().stickers.findIndex((s) => String(s.id) === k) + 1 || NaN : NaN; };
const db = () => JSON.parse(readFileSync('data/db.json', 'utf8'));
globalThis.numOf = (webp) => idOf(webp); // the sticker's place in the gallery, from the hidden key
// ID n on the label = the n-th sticker of the gallery
const file = (num, ext) => { const s = db().stickers[num - 1]; return s && existsSync(`data/stickers/${s.id}.${ext}`) ? readFileSync(`data/stickers/${s.id}.${ext}`) : null; };

export function openPack(p, how) {
  const up = uploads.get(p.directPath);
  if (!up) return problem('pack file was never uploaded');
  const keys = Buffer.from(hkdfSync('sha256', p.mediaKey, Buffer.alloc(0), 'WhatsApp Sticker Pack Keys', 112));
  const [iv, cipherKey, macKey] = [keys.subarray(0, 16), keys.subarray(16, 48), keys.subarray(48, 80)];
  const enc = up.body.subarray(0, -10);
  if (!createHmac('sha256', macKey).update(iv).update(enc).digest().subarray(0, 10).equals(up.body.subarray(-10))) problem('pack mac');
  const d = createDecipheriv('aes-256-cbc', cipherKey, iv);
  const zip = Buffer.concat([d.update(enc), d.final()]);
  if (!sha(zip).equals(Buffer.from(p.fileSha256)) || !sha(up.body).equals(Buffer.from(p.fileEncSha256))) problem('pack file hashes');
  if (Number(p.fileLength) !== zip.length || Number(p.stickerPackSize) !== zip.length) problem('pack size field');
  const n = ++stats.packs;
  mkdirSync('_packs', { recursive: true });
  writeFileSync(`_packs/${n}.zip`, zip);
  const out = `_packs/${n}`;
  rmSync(out, { recursive: true, force: true });
  execFileSync('python3', ['-I', '-c', `
import sys,zipfile
z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None
names=z.namelist(); assert len(names)==len(set(names)), 'same name twice'
assert all(i.compress_type==0 and i.flag_bits==0 and i.file_size<=1048576 for i in z.infolist()), 'zip entry rules'
z.extractall(sys.argv[2])`, `_packs/${n}.zip`, out]);
  const f = (name) => (name && existsSync(`${out}/${name}`) ? readFileSync(`${out}/${name}`) : null);
  const tray = f(p.trayIconFileName);
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  if (!uuid.test(p.stickerPackId) || p.trayIconFileName !== `${p.stickerPackId}.png` || tray?.readUInt32BE(16) !== 96 || tray.readUInt32BE(20) !== 96 || tray.length > 50 * 1024) problem(`pack id or tray icon ${p.trayIconFileName}`);
  // exactly the fields the pack made by WhatsApp has, no more and no less
  const has = Object.keys(p).sort().join(); const want = ['stickerPackId', 'name', 'stickers', 'fileLength', 'fileSha256', 'fileEncSha256', 'mediaKey', 'directPath', 'mediaKeyTimestamp', 'trayIconFileName', ...(net.failThumb ? [] : ['thumbnailDirectPath', 'thumbnailSha256', 'thumbnailEncSha256', 'thumbnailHeight', 'thumbnailWidth', 'imageDataHash']), 'stickerPackSize', 'stickerPackOrigin'].sort().join();
  if (has !== want) problem(`pack fields: ${has}`);
  if (p.stickerPackOrigin !== 2) problem('origin');
  if (!p.name || p.name.length > 128) problem(`pack name ${p.name?.length}`);
  if (p.stickers.length < 3 || p.stickers.length > 30) problem(`pack of ${p.stickers.length}`);
  if (zip.length > 9.6 * 1024 * 1024) problem(`pack of ${(zip.length / 1e6).toFixed(1)} MB`);
  if (new Set(p.stickers.map((s) => s.isAnimated)).size > 1) problem('animated and still in one pack');
  const ids = []; let light = 0; let sounds = 0; const copies = new Set(); const soundFiles = new Set(); const kinds = [];
  for (const s of p.stickers) {
    const webp = f(s.fileName);
    if (!webp) { problem(`sticker file missing ${s.fileName}`); continue; }
    if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.webp$/.test(s.fileName)) problem(`sticker file name ${s.fileName}`);
    if (Object.keys(s).sort().join() !== [...(s.audio ? ['audio'] : []), 'emojis', 'fileName', 'isAnimated', 'isLottie', 'mimetype'].sort().join()) problem(`sticker fields ${Object.keys(s)}`);
    if (s.emojis.length < 1 || s.emojis.length > 2) problem('emojis of a sticker');
    if (s.mimetype !== 'image/webp') problem('sticker mimetype');
    const moves = webp.includes('ANIM');
    if (moves !== s.isAnimated) problem('isAnimated is not what the file is');
    if (webp.length > (moves ? 500 : 100) * 1024) problem(`sticker of ${webp.length} bytes`);
    if (webp.readUIntLE(24, 3) !== 511 || webp.readUIntLE(27, 3) !== 511) problem('sticker is not 512x512');
    const id = net.idOf?.(webp) ?? idOf(webp); ids.push(id);
    if (net.foreign) { if (s.audio && !sha(f(s.audio.fileName)).equals(Buffer.from(s.audio.fileSha256))) problem('foreign sound'); sounds += s.audio ? 1 : 0; continue; }
    const about = exif(webp); if (!about['sticker-copy-id'] || copies.has(about['sticker-copy-id'])) problem(`ID ${id} has no mark of its own`); copies.add(about['sticker-copy-id']);
    const pic = file(id, 'webp');
    if (!pic || picOf(pic) !== picOf(webp)) { if (pic && lighterOf(webp, pic)) light++; else if (!(pic && startOf(webp, pic))) problem(`picture of ID ${id} is not the one in the gallery`); }
    const ogg = file(id, 'ogg');
    const silent = db().stickers[id - 1]?.sound === false || Boolean(ogg && net.quiet?.equals(ogg));
    if (s.audio) {
      sounds++;
      const a = f(s.audio.fileName);
      if (!a) { problem(`sound file missing for ID ${id}`); continue; }
      if (soundFiles.has(s.audio.fileName)) problem(`ID ${id} shares its sound file with another sticker`); soundFiles.add(s.audio.fileName);
      if (!sha(a).equals(Buffer.from(s.audio.fileSha256)) || s.audio.fileName !== `${sha(a).toString('hex')}.opus`) problem(`sound hash or name of ID ${id}`);
      const how2 = net.otherSound ? 'same' : ogg && howSame(a, ogg); kinds.push(how2);
      if (!how2) problem(`sound of ID ${id} is not the one in the gallery`);
      if (how2 === 'cut') problem(`sound of ID ${id} was cut (v31: long ones come alone)`);
      if (how2 === 'cut') stats.cut.push(id);
      if (how2 === 'copy' && !p.stickers.slice(0, p.stickers.indexOf(s)).some((x) => { const o = file(idOf(f(x.fileName)), 'ogg'); return o?.equals(ogg); })) problem(`the sound of ID ${id} was copied for no reason`);
      if (secondsOf(a) > 29.5) problem(`sound of ${secondsOf(a).toFixed(1)}s in a pack`);
      if (about['sound-sha256'] !== b64(sha(a))) problem(`label sound link of ID ${id}`);
      if (about['source-sound-sha256'] !== (how2 === 'same' || !ogg ? undefined : b64(sha(ogg)))) problem(`label source of ID ${id}: ${about['source-sound-sha256']}`);
      if (s.audio.mimetype !== 'audio/ogg; codecs=opus' || Buffer.from(s.audio.waveform || []).length !== 64) problem(`sound info of ID ${id}: ${s.audio.mimetype} ${s.audio.waveform?.length}`);
      if (silent) problem(`ID ${id} is silent but has a sound in the pack`);
    } else if (!silent) problem(`ID ${id} lost its sound in the pack`);
  }
  // two stickers = the first one is repeated, because the smallest pack is 3. nothing else may be there twice
  const once = [...new Set(ids)];
  if (!net.foreign && once.length !== ids.length) { if (ids.length === 3 && once.length < 3 && ids[0] === ids[2]) stats.twice++; else problem(`repeated stickers: ${ids}`); }
  if (!sounds) stats.silentPacks++;
  if (sounds && sounds !== p.stickers.length) problem('silent stickers inside a sound pack');
  if (sounds && how !== 142) problem(`sound pack sent in field ${how}`);
  if (!sounds && how !== 86) problem(`silent pack sent in field ${how}`);
  stats.inPacks.push(...once);
  stats.light = (stats.light || 0) + light;
  const files = execFileSync('ls', [out]).toString().trim().split('\n');
  const ext = files.reduce((m, x) => ((m[x.split('.').pop()] = (m[x.split('.').pop()] || 0) + 1), m), {});
  const secs = Math.round((Date.now() - net.asked) / 1000); net.times.push(secs);
  return `📦 PACK[${how}] "${p.name}" ${p.stickers.length} ${p.stickers[0]?.isAnimated ? 'animated' : 'still'}, ${sounds} with sound${light ? `, ${light} lighter` : ''}${kinds.includes('cut') ? `, ${kinds.filter((x) => x === 'cut').length} cut` : ''}, files ${JSON.stringify(ext)}, ${(zip.length / 1e6).toFixed(1)}MB, thumb ${p.thumbnailDirectPath ? 'yes' : 'no'} · after ${secs}s · IDs ${ids.join(',')} · ${[...new Set(p.stickers.map((s) => s.emojis.join('')))].join('')}`;
}

let singles = Promise.resolve();
const sock = {
  ev, user: { id: '201000000000:5@s.whatsapp.net', lid: '99999999:5@lid' },
  signalRepository: { lidMapping: { getPNForLID: async () => null } },
  sendMessage: async (jid, c, o = {}) => {
    if (net.failAll) throw new Error('no internet');
    const who = jid.slice(0, 4);
    if (c.poll) {
      if (c.poll.values.length > 12 || new Set(c.poll.values).size !== c.poll.values.length) problem(`poll with ${c.poll.values.length} options`);
      if (c.poll.name.length > 255) problem('poll question too long');
      const message = await real.generateWAMessageContent(c, {});
      const id = 'POLL' + Math.random().toString(16).slice(2, 10);
      lastPoll = { id, values: c.poll.values, secret: message.messageContextInfo.messageSecret };
      log.push([who, `📊 ${o.quoted ? '↩️(reply to ' + o.quoted.key.id + ') ' : ''}${c.poll.name.replace(/\n+/g, ' ⏎ ')} → ${c.poll.values.join(' | ')}`]);
      return { key: { id }, message };
    }
    if (c.sticker) {
      stats.alone.push(idOf(c.sticker));
      log.push([who, `🖼 STICKER (no sound, ${c.isAnimated ? 'animated' : 'still'}) "${label(c.sticker)}"`]);
      return { key: { id: 'x' + Math.random() }, message: { stickerMessage: {} } };
    }
    if (c.delete) { log.push([who, `🗑 DELETE ${c.delete.id}`]); return {}; }
    log.push([who, (o.quoted ? `↩️(reply to ${o.quoted.key.id}) ` : '') + c.text]);
    return { key: { id: 'x' + Math.random() }, message: { conversation: c.text } };
  },
  relayMessage: async (jid, m, o) => {
    const raw = Buffer.from(real.proto.Message.encode(m).finish());
    sent.push({ jid, message: m, id: o?.messageId, raw });
    // the copy that goes to the bot's own devices wraps the same message once more
    const dsm = official.decode(real.proto.Message.encode({ deviceSentMessage: { destinationJid: jid, message: m } }).finish()).deviceSentMessage.message;
    const msg = official.decode(raw);
    for (const [name, x] of [['message', msg], ['own copy', dsm]]) {
      const wrapped = x.audioStickerPackMessage?.message?.stickerPackMessage;
      const single = x.audioStickerMessage?.message?.stickerMessage;
      const pack = wrapped || x.stickerPackMessage;
      if (!pack && !single) { if (name === 'message') { if (process.env.STAGE) log.push([jid.slice(0, 4), `🔘 ${JSON.stringify(m).slice(0, 1500)}`]); else problem(`${name}: neither a pack nor a sound sticker`); } continue; }
      if (name === 'own copy') {
        if (!Buffer.from(official.encode(x).finish()).equals(Buffer.from(official.encode(msg).finish()))) problem('own copy is different');
        continue;
      }
      if (pack?.directPath?.startsWith('/real/')) { // a pack made by a phone, sent again: not one byte may change
        const now = officialEncode({ stickerPackMessage: official.decode(raw).audioStickerPackMessage?.message?.stickerPackMessage || official.decode(raw).stickerPackMessage });
        const same = net.originals?.get(pack.stickerPackId); const at = raw.indexOf(same.subarray(0, 40));
        if (!same || at < 0 || !raw.subarray(at, at + same.length).equals(same)) problem('the real pack was changed'); stats.packs++;
        log.push([jid.slice(0, 4), `📦 REAL PACK[${wrapped ? 142 : 86}] "${pack.name}" sent again, ${pack.stickers.length} stickers, unchanged (${now.length} bytes)`]);
      } else if (pack) log.push([jid.slice(0, 4), openPack(pack, wrapped ? 142 : 86)]);
      else {
        const webp = served.get(b64(single.fileSha256)); const ogg = served.get(b64(single.audioMessage.fileSha256));
        if (!webp) { problem(`single sticker not served: ${b64(single.fileSha256 || [])} ${JSON.stringify(Object.keys(single))}`); continue; }
        const id = idOf(webp);
        if (!file(id, 'ogg')?.equals(ogg)) problem(`single sticker ID ${id}: wrong sound`);
        stats.alone.push(id);
        log.push([jid.slice(0, 4), `🔊 SOUND_STICKER "${label(webp)}"`]);
      }
    }
  },
  waUploadToServer: async (path, o) => {
    net.uploads++;
    if (net.delay) await new Promise((r) => setTimeout(r, net.delay));
    if (net.failAll || (net.failPack && o.mediaType === 'sticker-pack')) throw new Error('Media upload failed on all hosts');
    if (net.failThumb && o.mediaType === 'thumbnail-sticker-pack') throw new Error('thumb failed');
    const id = '/v/' + o.mediaType + uploads.size;
    const body = readFileSync(path); net.bytes += body.length; await travel(body.length);
    if (sha(body).toString('base64') !== o.fileEncSha256B64) problem('upload hash');
    uploads.set(id, { type: o.mediaType, body });
    return { directPath: id, mediaUrl: 'https://x' + id };
  },
  updateMediaMessage: async () => {},
};
let socketConfig;
export const getMessage = (id) => socketConfig.getMessage({ id });
mock.module('@whiskeysockets/baileys', {
  defaultExport: (cfg) => { socketConfig = cfg; setTimeout(() => ev.emit('connection.update', { connection: 'open' }), 10); return sock; },
  namedExports: {
    ...Object.fromEntries(Object.entries(real).filter(([k]) => k !== 'default')),
    useMultiFileAuthState: async () => ({ state: {}, saveCreds() {} }),
    fetchLatestBaileysVersion: async () => ({ version: [2, 3000, 1] }),
    downloadMediaMessage: async (msg) => {
      const st = msg.message?.stickerMessage || msg.message?.imageMessage;
      if (st && !served.get(b64(st.fileSha256))) throw new Error('cannot download');
      return st ? served.get(b64(st.fileSha256)) : readFileSync(msg.message?.videoMessage?.test || `${S}/${globalThis.VID || 'small.mp4'}`);
    },
    downloadContentFromMessage: async (m, type) => { if (type === 'sticker-pack' && (!served.get(b64(m.fileSha256)) || net.gone?.equals(served.get(b64(m.fileSha256))))) throw new Error('cannot download the pack'); return (async function* () {
      yield served.get(b64(m.fileSha256));
    })(); },
    prepareWAMessageMedia: async (m, how) => {
      if (net.failAll) throw new Error('no internet');
      if (net.delay) await new Promise((r) => setTimeout(r, net.delay));
      net.uploads++;
      const temp = `_up${Math.random()}`; writeFileSync(temp, m.sticker || m.audio); // like Baileys: the upload goes through the function the bot gives
      try { await how.upload(temp, { mediaType: m.sticker ? 'sticker' : 'audio', fileEncSha256B64: sha(m.sticker || m.audio).toString('base64') }); net.uploads--; } finally { rmSync(temp, { force: true }); }
      return m.sticker
        ? { stickerMessage: { url: 'u', fileSha256: serve(m.sticker), fileEncSha256: sha(Buffer.from('e')), mediaKey: Buffer.alloc(32, 1), mimetype: 'image/webp', directPath: '/s' } }
        : { audioMessage: { url: 'a', fileSha256: serve(m.audio), fileEncSha256: sha(Buffer.from('f')), mediaKey: Buffer.alloc(32, 2), directPath: '/a', fileLength: m.audio.length } };
    },
  },
});
const realTimeout = globalThis.setTimeout;
globalThis.setTimeout = (f, ms, ...a) => realTimeout(f, (ms || 0) / 7, ...a);
const out = console.log; const boot = [];
if (process.env.SHOWBOOT) console.log = (...a) => { boot.push(a.join(' ')); };
await import(`${process.cwd()}/bot.js`);
if (process.env.SHOWBOOT) { console.log = out; console.log('--- window:\n' + boot.join('\n')); }
await new Promise((r) => realTimeout(r, 250));

let n = 0;
export const U = '10000000000001@lid'; // admin
export const W = '201999999999@s.whatsapp.net'; // normal user
export const X = '201888888888@s.whatsapp.net';
export const Y = '201777777777@s.whatsapp.net';
const names = { [U]: 'Admin', [W]: 'Walid', [X]: 'Sara', [Y]: 'Omar' };
export const msgOf = (from, message, extra = {}) => ({ key: { remoteJid: from, fromMe: false, id: `m${n++}` }, pushName: names[from], message, messageTimestamp: Math.floor(Date.now() / 1000), ...extra });
export const send = (from, message) => (net.asked = Date.now()) && ev.emit('messages.upsert', { type: 'notify', messages: [msgOf(from, message)] });
const idle = async (ms = 400) => { const t = Math.max(260, ms * 0.45); let last = -1; while (last !== log.length || net.busy) { last = log.length; await new Promise((r) => realTimeout(r, t)); } };
const show = (label, s) => { out(`\n===== ${label}`); for (const [j, t] of log.slice(s)) out(`[${j}] ${t}`); };
export const step = async (label, from, message, wait = 400) => { const s = log.length; send(from, message); await idle(wait); show(label, s); return log.slice(s).map(([, t]) => t); };
export const many = async (label, from, messages, wait = 1500) => { const s = log.length; ev.emit('messages.upsert', { type: 'notify', messages: messages.map((m) => msgOf(from, m)) }); await idle(wait); show(label, s); return log.slice(s).map(([, t]) => t); };
export function vote(label, voter = U, poll = lastPoll) {
  const opt = poll.values.find((v) => v.startsWith(label));
  if (!opt) { problem('no option ' + label + ' in ' + poll.values); return { conversation: '??' }; }
  const creator = '99999999@lid';
  const sign = Buffer.concat([Buffer.from(poll.id), Buffer.from(creator), Buffer.from(voter), Buffer.from('Poll Vote'), Buffer.from([1])]);
  const decKey = real.hmacSign(sign, real.hmacSign(poll.secret, Buffer.alloc(32)));
  const iv = randomBytes(12);
  const plain = real.proto.Message.PollVoteMessage.encode({ selectedOptions: [sha(Buffer.from(opt))] }).finish();
  const encPayload = real.aesEncryptGCM(plain, decKey, iv, Buffer.from(`${poll.id}\u0000${voter}`));
  return { pollUpdateMessage: { pollCreationMessageKey: { id: poll.id, remoteJid: '201000000000@s.whatsapp.net', fromMe: false }, vote: { encPayload, encIv: iv }, senderTimestampMs: Date.now() } };
}
// ---- stickers as they arrive from WhatsApp (raw bytes -> decoded by Baileys' proto, which the bot patched)
function varint(v) { const o = []; while (v > 127) { o.push((v & 0x7f) | 0x80); v = Math.floor(v / 128); } o.push(v); return Buffer.from(o); }
export const field = (no, bytes) => Buffer.concat([varint((no << 3) | 2), varint(bytes.length), bytes]);
function stickerBytes(webp, { animated = true } = {}) {
  return Buffer.from(real.proto.Message.StickerMessage.encode({ url: 'u', fileSha256: serve(webp), fileEncSha256: randomBytes(32), mediaKey: randomBytes(32), mimetype: 'image/webp', directPath: '/s', isAnimated: animated }).finish());
}
export function soundSticker(webp, ogg, { wrapped = true, seconds = 2 } = {}) {
  const audio = Buffer.from(real.proto.Message.AudioMessage.encode({ url: 'a', mimetype: 'audio/ogg; codecs=opus', fileSha256: serve(ogg), seconds, mediaKey: randomBytes(32), directPath: '/a', waveform: Buffer.alloc(64, 40) }).finish());
  const withAudio = Buffer.concat([stickerBytes(webp), varint(24 << 3), varint(0), field(26, audio)]);
  const raw = wrapped ? field(134, field(1, field(26, withAudio))) : field(26, withAudio);
  return real.proto.Message.decode(raw);
}
export const silentSticker = (webp, o) => real.proto.Message.decode(field(26, stickerBytes(webp, o)));
export const anim = readFileSync(`${A}/anim.webp`);
export const still = readFileSync(`${A}/still.webp`);
export const ogg1 = readFileSync(`${A}/other.ogg`);
export const ogg2 = readFileSync(`${A}/other2.ogg`);
// the same picture must not look like the same download: change one byte near the end
export const variant = (buf, k) => { const b = Buffer.from(buf); b[b.length - 1] ^= k; return b; };
const photo = readFileSync(`${A}/photo.jpg`);
export const img = () => ({ imageMessage: { url: 'i', mimetype: 'image/jpeg', fileSha256: serve(photo), mediaKey: randomBytes(32), directPath: '/i' } });
export const voice = (ogg) => ({ audioMessage: { url: 'a', mimetype: 'audio/ogg; codecs=opus', ptt: true, seconds: 2, fileSha256: serve(ogg), mediaKey: randomBytes(32), directPath: '/a', waveform: Buffer.alloc(64, 30) } });
export const video = (path, caption) => ({ videoMessage: { fileLength: 5000, test: path, ...(caption && { caption }) } });
export const vid2 = (caption) => ({ videoMessage: { fileLength: 5000, ...(caption && { caption }) } });
export const tap = (id) => ({ templateButtonReplyMessage: { selectedId: id } });
export const say = (t) => ({ conversation: t });
export const options = () => lastPoll.values;
export const gallery = db;
/** ends a test: every ID in want must have arrived exactly `times` */
export function expect(label, want, got) {
  const a = JSON.stringify([...want].sort((x, y) => x - y)); const b = JSON.stringify([...got].sort((x, y) => x - y));
  if (a !== b) problem(`${label}: expected ${a} got ${b}`); else out(`✅ ${label}: ${want.length} ستيكر، ولا واحد ناقص ولا مكرر`);
}
export const check = (c, label) => { if (c) out(`✅ ${label}`); else problem(label); };
export const reset = () => { stats.inPacks = []; stats.alone = []; stats.cut = []; stats.twice = 0; stats.silentPacks = 0; };
export function finish() {
  out(`\n${stats.problems.length ? `❌ ${stats.problems.length} PROBLEMS:\n- ${stats.problems.join('\n- ')}` : 'NO PROBLEMS'} (${stats.packs} packs opened)`);
  process.exit(stats.problems.length ? 1 : 0);
}
