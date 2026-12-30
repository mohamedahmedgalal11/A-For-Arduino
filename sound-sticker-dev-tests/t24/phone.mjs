// a sticker pack the way a phone makes it: written with the official definitions, zipped by python (compressed, like some phones do)
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
const sha = (b) => createHash('sha256').update(b).digest();
export const originals = new Map(); // pack id -> the bytes of its message, exactly as the phone wrote them
export function phonePack(h, { name = 'ستيكراتي', stickers, publisher, compress = true, soundFile = (ogg) => `${sha(ogg).toString('hex')}.opus`, wrap = 142 }) {
  const id = randomUUID(); const dir = mkdtempSync(`${tmpdir()}/phone-`); const files = [];
  const add = (n, data) => { writeFileSync(`${dir}/${n}`, data); files.push(n); };
  const list = stickers.map(({ webp, ogg }) => { const n = `${randomUUID()}${randomUUID().slice(8)}.webp`; add(n, webp); if (ogg) add(soundFile(ogg), ogg);
    return { fileName: n, isAnimated: webp.includes('ANIM'), emojis: ['😂'], mimetype: 'image/webp', ...(ogg && { audio: { fileName: soundFile(ogg), fileSha256: sha(ogg), mimetype: 'audio/ogg; codecs=opus', waveform: Buffer.alloc(64, 9) } }) }; });
  add(`${id}.png`, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
  execFileSync('python3', ['-I', '-c', `import sys,zipfile,os\nz=zipfile.ZipFile(sys.argv[1],'w',${compress ? 'zipfile.ZIP_DEFLATED' : 'zipfile.ZIP_STORED'})\nfor f in sys.argv[3:]: z.write(os.path.join(sys.argv[2],f),f)\nz.close()`, `${dir}/p.zip`, dir, ...files]);
  const zip = readFileSync(`${dir}/p.zip`); rmSync(dir, { recursive: true });
  const pack = { stickerPackId: id, name, ...(publisher && { publisher }), stickers: list, fileLength: zip.length, fileSha256: h.serve(zip), fileEncSha256: randomBytes(32), mediaKey: randomBytes(32), directPath: `/real/${id}`, mediaKeyTimestamp: 1766600000, trayIconFileName: `${id}.png`, thumbnailDirectPath: '/real/t', thumbnailSha256: randomBytes(32), thumbnailEncSha256: randomBytes(32), thumbnailHeight: 252, thumbnailWidth: 252, imageDataHash: randomBytes(32).toString('base64'), stickerPackSize: zip.length, stickerPackOrigin: 2 };
  const inner = { stickerPackMessage: pack }; const bytes = h.officialEncode(wrap ? { audioStickerPackMessage: { message: inner } } : inner);
  const plain = h.officialEncode(inner); originals.set(id, plain); // tag + length + the pack itself
  return { id, zip, bytes, plain, message: h.real.proto.Message.decode(bytes) };
}
