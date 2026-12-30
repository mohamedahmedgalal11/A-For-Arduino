// the real sending code of Baileys (nothing mocked but the network): what would really go out for a pack with sound?
import { WebSocketServer } from 'ws';
import protobuf from 'protobufjs';
import { readFileSync } from 'node:fs';
import * as B from '@whiskeysockets/baileys';
import pino from 'pino';
import { makeStickerPack, packSupported, rawPack, samePack, sendStickerPack } from './stickerpack.js';
import { phonePack } from './phone.mjs';
import { statSync } from 'node:fs';
import { labelSticker, sendSoundSticker } from './soundsticker.js';
const S = process.env.S; let bad = 0; const ok = (c, m) => { if (!c) bad++; console.log((c ? '✅ ' : '❌ ') + m); };
const official = protobuf.parse(readFileSync(`${S}/packs25/_wppconnect_wa-proto/package/WAProto.proto`, 'utf8').replace(/\brequired\b/g, 'optional'), { keepCase: true }).root.lookupType('waproto.Message');
ok(packSupported() === (process.env.EXPECT !== 'off'), `packSupported = ${packSupported()}`);
const frames = []; const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' }); await new Promise((r) => wss.on('listening', r));
wss.on('connection', (ws) => ws.on('message', (d) => frames.push(Buffer.from(d))));
const dev = (user, server, ...ids) => ids.map((device) => ({ user, server, device }));
const cache = { 201000000000: dev('201000000000', 's.whatsapp.net', 0, 5), 201999999999: dev('201999999999', 's.whatsapp.net', 0, 12), 99999999: dev('99999999', 'lid', 0, 5), 77777777: dev('77777777', 'lid', 0) };
const plain = [];
const sock = B.default({ version: [2, 3000, 1], waWebSocketUrl: `ws://127.0.0.1:${wss.address().port}/`, logger: pino({ level: 'silent' }), printQRInTerminal: false,
  auth: { creds: { ...B.initAuthCreds(), me: { id: '201000000000:5@s.whatsapp.net', lid: '99999999:5@lid', name: 'bot' }, account: { details: Buffer.alloc(8, 1), accountSignatureKey: Buffer.alloc(32, 1), accountSignature: Buffer.alloc(64, 1), deviceSignature: Buffer.alloc(64, 1) } }, keys: { get: async () => ({}), set: async () => {} } },
  userDevicesCache: { mget: async (u) => Object.fromEntries(u.map((x) => [x, cache[x]])), get: async (u) => cache[u], set: async () => {}, mset: async () => {}, del: async () => {} },
  makeSignalRepository: () => ({ validateSession: async () => ({ exists: true }), encryptMessage: async ({ jid, data }) => { plain.push({ jid, data: Buffer.from(data) }); return { type: 'msg', ciphertext: Buffer.from(data) }; }, lidMapping: { getLIDsForPNs: async () => [], getLIDForPN: async () => null, getPNForLID: async () => null, storeLIDPNMappings: async () => {} }, migrateSession: async () => ({ migrated: 0 }), hasSenderKey: async () => false }),
});
process.on('unhandledRejection', () => {});
for (let i = 0; i < 50 && !frames.length; i++) await new Promise((r) => setTimeout(r, 50));
ok(frames.length > 0, 'connected to the local fake server');
sock.waUploadToServer = async (p, o) => ({ directPath: '/v/' + o.mediaType });
const seen = []; const other = new Set();
const out = async () => { await new Promise((r) => setTimeout(r, 250)); for (const f of frames.splice(0)) { try { if (f.readUIntBE(0, 3) !== f.length - 3) continue; const n = await B.decodeBinaryNode(f.subarray(3)); if (n.tag === 'message') seen.push(n); else other.add(`${n.tag} ${n.attrs.type || ''} ${n.attrs.xmlns || ''}`); } catch { /* the hello */ } } return seen.at(-1); };
const unpad = (d) => d.subarray(0, d.length - d[d.length - 1]);
const pics = [1, 2, 3].map((k) => readFileSync(`${S}/t22/pics/a${k}.webp`)); const ogg = readFileSync(`${S}/assets/other.ogg`);
const stickers = (sound) => pics.map((w, i) => ({ webp: labelSticker(w, sound ? ogg : null, { name: 'N', publisher: `ID ${i + 1}` }), ogg: sound ? ogg : null, animated: true, emojis: ['😂'], waveform: Buffer.alloc(64, 7) }));
for (const [name, jid, sound] of [['pack with sound to a phone number', '201999999999@s.whatsapp.net', true], ['pack with sound to a hidden number (lid)', '77777777@lid', true], ['pack without sound', '201999999999@s.whatsapp.net', false]]) {
  plain.length = 0; const m = await sendStickerPack(sock, jid, await makeStickerPack(sock, { name: 'اسم', publisher: 'p', stickers: stickers(sound) })); const node = await out();
  ok(node.tag === 'message' && node.attrs.type === 'media' && node.attrs.to === jid && node.attrs.id === m.key.id, `${name}: <message type="${node.attrs.type}">`);
  const encs = node.content.find((c) => c.tag === 'participants').content.map((to) => to.content[0]);
  ok(encs.length === plain.length && encs.length >= 2 && encs.every((e) => e.attrs.mediatype === (process.env.EXPECT === 'off' ? undefined : 'sticker_pack')), `   ${encs.length} devices, all with mediatype="${encs[0].attrs.mediatype}"`);
  for (const { jid: to, data } of plain) { const x = official.decode(unpad(data)); const own = to.startsWith('201000000000') || to.startsWith('99999999'); const msg = own ? x.deviceSentMessage.message : x; const p = sound ? msg.audioStickerPackMessage.message.stickerPackMessage : msg.stickerPackMessage;
    ok(p.stickers.length === 3 && p.stickers.every((s) => (sound ? /^[0-9a-f]{64}\.opus$/.test(s.audio?.fileName) && s.audio.fileSha256.length === 32 && s.audio.waveform.length === 64 : !s.audio)) && p.name === 'اسم' && (sound ? !msg.stickerPackMessage : true), `   ${own ? 'own' : 'other'} device ${to}: 3 stickers, sound ${sound ? 'in every one' : 'none'}`); }
  // the phone asks again (retry)
  await sock.relayMessage(jid, m.message, { messageId: m.key.id, participant: { jid: jid.replace('@', ':0@').replace(':0@', '@'), count: 1 } }); const again = await out(); const enc = again.content.find((c) => c.tag === 'enc');
  const first = plain.find((x) => x.jid.startsWith(jid.split('@')[0])); ok(unpad(Buffer.from(enc.content)).equals(unpad(first.data)), `   re-send after a retry is the same message, sound included`);
}
// a real pack that came from a phone, sent again without any change
{ const h = { serve: () => Buffer.alloc(32, 3), officialEncode: (m) => Buffer.from(official.encode(official.fromObject(m)).finish()), real: B };
  const phone = phonePack(h, { stickers: pics.map((webp) => ({ webp, ogg })) }); const got = rawPack(phone.message.stickerPackMessage); ok(got.wrap === 142 && phone.plain.subarray(-got.raw.length).equals(got.raw), 'a pack from a phone is read with every byte');
  plain.length = 0; const jid = '201999999999@s.whatsapp.net'; await sendStickerPack(sock, jid, samePack(got)); const node = await out(); const encs = node.content.find((c) => c.tag === 'participants').content.map((to) => to.content[0]);
  ok(encs.every((e) => e.attrs.mediatype === 'sticker_pack'), '   mediatype on every device');
  for (const { jid: to, data } of plain) { const msg = unpad(data); ok(msg.includes(got.raw), `   ${to}: the same ${got.raw.length} bytes`); if (to.startsWith('201999')) ok(msg.subarray(0, phone.bytes.length).equals(phone.bytes), '   and the wrapper too: identical to what the phone sent'); } }
// measuring the upload speed: what the bot does with every upload, on the real Baileys code
{ const calls = []; const upload = sock.waUploadToServer; ok(typeof upload === 'function' && Object.getOwnPropertyDescriptor(sock, 'waUploadToServer').writable, 'the upload function can be wrapped');
  sock.waUploadToServer = async (file, o) => { calls.push([typeof file, statSync(file).size, o.mediaType]); return upload(file, o); };
  await B.prepareWAMessageMedia({ sticker: pics[0] }, { upload: sock.waUploadToServer }); await makeStickerPack(sock, { name: 'x', stickers: stickers(true) });
  ok(calls.length === 3 && calls.every(([t, size]) => t === 'string' && size > 1000), `   it always gets a file that is there: ${calls.map((c) => `${c[2]} ${c[1]}`).join(', ')}`); }
{ const { default: makeReal } = B; const x = makeReal({ version: [2, 3000, 1], waWebSocketUrl: `ws://127.0.0.1:${wss.address().port}/`, logger: pino({ level: 'silent' }), auth: { creds: B.initAuthCreds(), keys: { get: async () => ({}), set: async () => {} } } }); ok(typeof x.waUploadToServer === 'function' && x.waUploadToServer.length >= 1, 'a fresh Baileys socket has its own upload function'); }

console.log('other things Baileys sent:', [...other].join(' | '), '· messages:', seen.length);

console.log(bad ? `❌ ${bad} failed` : 'all good'); process.exit(bad ? 1 : 0);
