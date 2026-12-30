// v24 opens a gallery that older versions made: every sticker must still be there, and must arrive, in a pack (alone only if there is just one). people get only the ones with sound, the admin gets all
import { U, W, check, expect, finish, gallery, options, picOf, reset, stats, step, tap, vote, say } from './h.mjs';
import { existsSync, readFileSync } from 'node:fs';
const g = gallery(); const all = g.stickers.map((_, i) => i + 1); const heard = all.filter((n) => g.stickers[n - 1].sound !== false);
console.log('stickers:', g.stickers.map((s, i) => `${i + 1}:${s.sound === false ? 'silent' : 'sound'}/${s.animated === false ? 'still' : 'moving'}${s.soundSha === undefined ? '/no-sha' : ''}`).join(' '));
console.log('old settings:', JSON.stringify(g.settings || {}));
let r = await step('panel', U, tap('adm')); check(r[0].includes(`الستيكرات: ${all.length} ✅ كلهم موجودين`), `panel: ${all.length} stickers, all files there`);
let got = [];
const collect = () => { got.push(...stats.inPacks, ...stats.alone); const p = [stats.inPacks.length, stats.alone.length]; reset(); return p; };
reset(); await step('admin: all stickers', U, tap('adm:list:0'), 2500); let how = collect(); while (options().some((o) => o.startsWith('➕'))) { await step('more', U, vote('➕', U), 2500); const h = collect(); how = [how[0] + h[0], how[1] + h[1]]; }
expect('admin', all, got); console.log(`   in packs: ${how[0]}, alone: ${how[1]}`); check(how[0] > 0, 'packs are used, whatever the old settings say'); check(how[1] <= (all.length - heard.length === 1 ? 1 : 0) + (heard.length === 1 ? 1 : 0), 'nothing alone, except a silent one when there is only one');
got = []; reset(); r = await step('user: all', W, tap('pk:all:0'), 1200);
while (options().some((o) => o.startsWith('⭐ الكل') || /^\d+ ستيكر$/.test(o))) { const o = options().find((x) => x.startsWith('⭐ الكل (')) || options().filter((x) => /^\d+ ستيكر$/.test(x)).at(-1); await step(o, W, vote(o, W), 2500); collect(); }
check(stats.alone.every((n) => heard.filter((m) => g.stickers[m - 1].pack === g.stickers[n - 1].pack).length === 1), 'user: alone only when it is the only one of its section'); got.push(...stats.inPacks, ...stats.alone); expect('user', heard, got);
// and by section, as an admin and as a user
got = []; reset(); for (const p of [0, ...g.packs.map((x) => x.id)]) { if (!g.stickers.some((s) => s.pack === p)) continue; await step(`section ${p}`, U, tap(`pk:${p}:0`), 1200); collect(); } expect('section by section', all, got);
got = []; reset(); for (let at = 0; at < all.length; at += 20) await step(`one by one from ${at}`, U, tap(`po:all:${at}:20`), 1500); collect(); expect('one by one', all, got);
finish();
