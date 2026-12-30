import * as h from './h.mjs'; import { readFileSync, readdirSync } from 'node:fs';
const { U, step, check, finish, gallery, net, say, vote, serve, stats, real, officialDecode } = h; 
const f = readdirSync('data/debug').find((x) => x.endsWith('.json')); const saved = JSON.parse(readFileSync(`data/debug/${f}`)); console.log('saved by v22:', Object.keys(saved).join(), '· settings:', JSON.stringify(gallery().settings));
serve(readFileSync(`data/debug/${f.replace('.json', '.zip')}`)); const raw = Buffer.from(saved.raw, 'base64'); const id = raw.subarray(2, 38).toString(); net.originals = new Map([[id, h.field(86, raw)]]);
await step('/packtest', U, say('/packtest'), 900); let r = await step('❌', U, vote('❌ ما فتحش', U), 1200); check(r.some((t) => t.includes('REAL PACK[142]') && t.includes('3 stickers, unchanged')), 'the pack saved by v22 is used'); finish();
