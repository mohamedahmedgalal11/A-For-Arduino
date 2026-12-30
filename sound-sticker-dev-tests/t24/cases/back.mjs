// stickers that come back from a pack, and phones that ask for the pack again
import { U, W, check, exif, expect, finish, gallery, getMessage, log, net, options, real, reset, sent, soundSticker, silentSticker, stats, step, tap } from './h.mjs';
import { readFileSync, readdirSync } from 'node:fs';
await new Promise((r) => setTimeout(r, 30_000));
reset(); let r = await step('pack on a slow line', W, tap('pn:2:0:12'), 900); check(/, \d+ lighter/.test(r.find((t) => t.includes('PACK['))), 'some stickers are lighter copies');
const m = sent.at(-1); const again = Buffer.from(real.proto.Message.encode(await getMessage(m.id)).finish()); check(again.equals(m.raw) && again.length > 500, `a phone that missed it gets the same bytes, sound included (${again.length} bytes)`);
const n = gallery().stickers.length; net.speed = 0;
for (let d = 1; d <= stats.packs; d++) for (const f of readdirSync(`_packs/${d}`).filter((x) => x.endsWith('.webp'))) {
  const webp = readFileSync(`_packs/${d}/${f}`); const id = numOf(webp); const st = gallery().stickers[id - 1];
  reset(); r = await step(`${id} comes back silent`, W, silentSticker(webp), 500); check(stats.alone.length === 1 && stats.alone[0] === id, `${id} answered with its sound`);
  r = await step(`${id} comes back with sound`, W, soundSticker(webp, readFileSync(`data/stickers/${st.id}.ogg`)), 500); check(stats.alone.length === 2 && stats.alone[1] === id && r.some((t) => t.includes('بصوته')), `${id} is already in the gallery`);
}
check(gallery().stickers.length === n, 'nothing added twice'); finish();
