// makes a gallery without going through the chat: node fixture.mjs <dir> '<json list of stickers>'
// every sticker gets its own picture and its own sound. kinds: a = animated, p = photo (still), x = old one without sound (animated), y = old one without sound (still)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const [dir, spec, extra] = process.argv.slice(2);
const A = `${process.env.S}/assets`;
const ogg = readFileSync(`${A}/other.ogg`);
const long = readFileSync(`${process.env.S}/t23/long.ogg`);
import { readdirSync } from 'node:fs';
const V = `${process.env.S}/video/out`; const natural = readdirSync(V).filter((f) => /_\d+\.webp$/.test(f)).map((f) => ({ webp: readFileSync(`${V}/${f}`), ogg: readFileSync(`${V}/${f.replace('.webp', '.ogg')}`) }));
const { DEFAULT_PACKS } = await import(`${dir}/texts.js`);
const { default: sharp } = await import('sharp');
const PICS = `${process.env.S}/t22/pics`; mkdirSync(PICS, { recursive: true });
// real, valid pictures: a number on a coloured square, moving (3 frames) or still
async function pic(kind, id) {
  const f = `${PICS}/${kind}${id}.webp`;
  try { return readFileSync(f); } catch { /* make it */ }
  const frame = (k) => sharp({ create: { width: 512, height: 512, channels: 4, background: { r: (id * 53) % 256, g: (id * 97) % 256, b: (id * 151) % 256, alpha: 1 } } })
    .composite([{ input: Buffer.from(`<svg width="512" height="512"><text x="${60 + k * 60}" y="${280 + k * 30}" font-size="150" fill="#fff">${kind}${id}</text></svg>`) }]).raw().toBuffer();
  const n = kind === 'a' ? 3 : 1;
  const raw = Buffer.concat(await Promise.all(Array.from({ length: n }, (_, k) => frame(k))));
  const buf = await sharp(raw, { raw: { width: 512, height: 512 * n, channels: 4, ...(n > 1 && { pageHeight: 512 }) } }).webp({ quality: 60, delay: n > 1 ? [100, 100, 100] : undefined }).toBuffer();
  writeFileSync(f, buf);
  return buf;
}
const mix = (buf, k, back) => { const b = Buffer.from(buf); b.writeUInt32LE(k * 2654435761 >>> 0, b.length - back); return b; };
mkdirSync(`${dir}/data/stickers`, { recursive: true });
const list = JSON.parse(spec);
const pics = await Promise.all(list.map(([kind], i) => pic('py'.includes(kind) ? 'p' : 'a', i + 1)));
const stickers = list.map(([kind, pack, owner, more = {}], i) => {
  const id = i + 1; const silent = 'xy'.includes(kind); const isStill = 'py'.includes(kind);
  // the EXIF of these files is at the end, so change the image data itself, further back
  let webp = pics[i];
  if (more.webpBytes) { const pad = Buffer.alloc(8 + more.webpBytes); pad.write('JUNK', 0); pad.writeUInt32LE(more.webpBytes, 4); webp = Buffer.concat([webp, pad]); webp.writeUInt32LE(webp.length - 8, 4); }
  if (more.webp) webp = readFileSync(more.webp);
  if (more.broken) { const x = Buffer.alloc(30); x.write('RIFF', 0); x.writeUInt32LE(22, 4); x.write('WEBPVP8X', 8); x.writeUInt32LE(10, 16); webp = x; }
  let sound = mix(more.long ? long : ogg, more.sameSoundAs || id, 40);
  if (more.real) { const r = natural[id % natural.length]; webp = Buffer.from(r.webp); webp[webp.length - 3] ^= id; webp[webp.length - 9] ^= (id * 7) & 255; sound = mix(r.ogg, id, 40); }
  if (more.quiet) sound = readFileSync(`${process.env.S}/t24/quiet.ogg`); // has a sound file, but nothing can be heard in it
  if (more.oggBytes) sound = Buffer.concat([sound, Buffer.alloc(more.oggBytes, id)]);
  if (more.missing !== 'webp') writeFileSync(`${dir}/data/stickers/${id}.webp`, webp);
  if (!silent && more.missing !== 'ogg') writeFileSync(`${dir}/data/stickers/${id}.ogg`, sound);
  const s = { id, pack, owner: owner === 'admin' ? 'lid:10000000000001' : `2010000000${owner}`, ownerName: owner === 'admin' ? 'Admin' : `Person ${owner}`, ownerNumber: owner === 'admin' ? null : `2010000000${owner}`, ownerLid: owner === 'admin' ? '10000000000001' : null, created: '2026-12-10T10:00:00.000Z', seconds: more.seconds ?? 3, waveform: Buffer.alloc(64, 20).toString('base64'), soundSha: silent ? null : createHash('sha256').update(sound).digest('base64'), ...(silent && { sound: false }), ...(isStill && { animated: false }), ...more.db };
  for (const k of more.drop || []) delete s[k];
  return s;
});
const packs = DEFAULT_PACKS.map((name, i) => ({ id: i + 1, name }));
writeFileSync(`${dir}/data/db.json`, JSON.stringify({ nextPack: packs.length + 1, nextSticker: stickers.length + 1, packs, stickers, seeded: true, settings: {}, ...JSON.parse(extra?.startsWith('{') ? extra : '{}') }, null, 1));
