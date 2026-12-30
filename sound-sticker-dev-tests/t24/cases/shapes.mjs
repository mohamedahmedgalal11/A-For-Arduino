// stickers made by other apps: small, heavy or long pictures, long sounds, one sound used three times. all of them in one pack, all with sound
import { U, W, check, exif, expect, finish, gallery, options, reset, silentSticker, soundSticker, stats, step, tap, vote } from './h.mjs';
import { readFileSync, readdirSync } from 'node:fs';
const all = gallery().stickers.map((_, i) => i + 1); const packs = (r) => r.filter((t) => t.includes('PACK['));
reset(); let r = await step('admin', U, tap('pk:2:0'), 1500); check(packs(r).length === 1 && packs(r)[0].includes(`${all.length - 2} animated, ${all.length - 2} with sound`) && stats.alone.length === 2, 'one pack, the two long sounds alone (v31), nothing silent'); expect('admin', all, [...stats.inPacks, ...stats.alone]);
await step('user', W, tap('pk:2:0')); reset(); r = await step('all', W, vote('⭐ الكل', W), 1200); check(stats.alone.length === 2 && !stats.cut.length, 'the two long sounds come alone, not cut'); const cutIds = [...stats.alone]; expect('user', all, [...stats.inPacks, ...stats.alone]);
check(r.some((t) => t.startsWith('👇 ودول لوحدهم بصوتهم كله')), 'the text says why');
const d = `_packs/${stats.packs}`; const n = all.length;
for (const f of readdirSync(d).filter((x) => x.endsWith('.webp'))) {
  const webp = readFileSync(`${d}/${f}`); const about = exif(webp); const id = numOf(webp); const ogg = readFileSync(`${d}/${Buffer.from(about['sound-sha256'], 'base64').toString('hex')}.opus`);
  reset(); r = await step(`${id} comes back silent`, W, silentSticker(webp), 400); check(stats.alone.join() === String(id), `${id}: answered with the same sticker and its whole sound`);
  const cut = cutIds.includes(id); reset();
  r = await step(`${id} comes back with the sound it has in the pack`, W, soundSticker(webp, ogg), 400);
  check(stats.alone.join() === String(id) && r.some((t) => t.includes('بصوته')), `${id}: sent back alone with its whole sound${cut ? ' (it came alone)' : ''}`);
}
check(gallery().stickers.length === n, 'nothing was added'); finish();
