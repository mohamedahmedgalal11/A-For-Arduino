import { U, W, check, expect, finish, gallery, net, options, reset, say, stats, step, tap, voice, vote, ogg2, variant, silentSticker } from './h.mjs';
import { readFileSync } from 'node:fs'; const { labelSticker } = await import('./soundsticker.js');
const ours = (n) => { const s = gallery().stickers[n - 1]; return labelSticker(readFileSync(`data/stickers/${s.id}.webp`), null, { name: 'x', publisher: 'x', key: s.id }); };
// 😂(2): Person 01 made 5 (1 photo), Person 02 made 3, Person 03 made 2, Person 04 made 1 · 🐱(4): one sticker of Person 05 · ⚽(5): only the admin, 3
const n = (r, re) => r.filter((t) => re.test(t)).length; const all2 = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const maker = (id) => gallery().stickers[id - 1].ownerName; const packs = (r) => r.filter((t) => t.includes('PACK['));
// right under each pack: who made what, exactly the IDs that are inside
const under = (r) => r.every((t, i) => {
  if (!t.includes('PACK[')) return true;
  const ids = [...new Set(t.match(/IDs ([\d,]+)/)[1].split(',').map(Number))].sort((a, b) => a - b); const by = [...new Set(ids.map(maker))]; const info = r[i + 1]; const title = t.match(/"([^"]+)"/)[1];
  const silent = title.startsWith('🔇');
  if (!silent && !(by.length === 1 ? title.startsWith(`👤 ${by[0]} • Meedo`) : by.length < 4 ? title.startsWith('👥 ') && by.every((b) => title.includes(b)) : title.startsWith(`👥 ${by.length} أشخاص • Meedo`))) { console.log('title?', title, by); return false; }
  if (/🆔|\bID\b/.test(info)) return false; // v31: no IDs
  if (by.length === 1) return info.startsWith(`👆 👤 ${by[0]}`) && info.includes(`📦 ${ids.length} ستيكر`);
  return info.startsWith(`👆 📦 ${ids.length} ستيكر`) && by.every((b) => info.split('\n').some((l) => l.startsWith(`👤 ${b}`) && l.endsWith(`· ${ids.filter((x) => maker(x) === b).length} ستيكر`)));
});
let r = await step('panel', U, tap('adm')); check(r[0].includes('✅ كلهم موجودين') && !r[0].includes('🔇'), 'panel says every file is there, none silent');
reset(); r = await step('open 😂', U, tap('pk:2:0'), 1500);
check(packs(r).length === 3 && !stats.alone.length && stats.twice === 0, 'a pack for each person with 2 or more; the only single one joined the smallest pack, so nothing is alone'); check(under(r), 'title with the name first; names, numbers and IDs right under each pack');
check(r.some((t) => t.includes('Person 03 + Person 04') || t.includes('Person 04 + Person 03')), 'the two people share a pack with both names'); check(n(r, /⏱ [\d.]+ ميجا في \d+ ثانية$/) === 3, 'with the time');
expect('😂 as admin', all2, stats.inPacks);
check(options().some((o) => o.includes('امسح ستيكر من دول')) && options().some((o) => o.includes('واحد واحد')) && options().some((o) => o.startsWith('🧪')), 'delete, one by one, test');
reset(); r = await step('open 😂 again', U, tap('pk:2:0'), 1500); check(n(r, /⏱/) === 0 && packs(r).length === 3, 'second time: nothing is uploaded, so no time is shown');
reset(); r = await step('one by one', U, vote('🔊 ابعتهم', U), 1500); check(n(r, /SOUND_STICKER/) === 11 && n(r, /^👆 [^\n]+\n👤/) === 11, 'one by one, each with its info as before'); expect('one by one', all2, stats.alone);
reset(); r = await step('open 🐱 (1)', U, tap('pk:4:0'), 900); check(n(r, /SOUND_STICKER/) === 1 && !packs(r).length, 'the only sticker of the section comes alone');
reset(); r = await step('open ⚽ (3 by one person)', U, tap('pk:5:0'), 900); check(packs(r).length === 1 && !n(r, /شخص/) && under(r), 'one pack, no explanation needed');
reset(); r = await step('panel: all stickers', U, tap('adm:list:0'), 1500); expect('all stickers from the panel', Array.from({ length: 15 }, (_, i) => i + 1), stats.inPacks); check(!stats.alone.length && under(r), 'the two people with one sticker share a pack'); check(options().at(-1).includes('لوحة الأدمن'), 'back to the panel');
r = await step('gallery all', U, tap('pk:all:0'), 1500);
// deleting still shows them one by one
reset(); r = await step('delete from these', U, tap('adm:pick:2:0'), 1200); check(!stats.inPacks.length && stats.alone.length === 5, 'delete list: one by one, 5 at a time'); await step('more', U, vote('➕ كمان', U), 1200);
await step('delete', U, say('امسح'), 700); r = await step('sends sticker 3', U, silentSticker(ours(3)), 900); await step('yes', U, vote('✅ أيوه', U), 700);
reset(); r = await step('open 😂 after deleting', U, tap('pk:2:0'), 1500); expect('😂 after deleting: IDs moved down', all2.slice(0, 10), stats.inPacks); check(under(r), 'names are still right');
// new sound: the cached pack must not be used
await step('/soundrename', U, say('/soundrename')); await step('sends 1', U, silentSticker(ours(1)), 900); await step('new sound', U, voice(variant(ogg2, 3)), 900);
reset(); await step('open 😂 again: the mock compares every sound with the gallery', U, tap('pk:2:0'), 1500); expect('with the new sound', all2.slice(0, 10), stats.inPacks);
await step('/stickerrename ضحك', U, say('/stickerrename ضحك'), 700); await step('sends 2', U, silentSticker(ours(2)), 900); check(gallery().stickers[1].name === 'ضحك', 'renamed by sending it'); reset(); await step('and with the new name', U, tap('pk:2:0'), 1500); expect('with the new name', all2.slice(0, 10), stats.inPacks);
r = await step('settings', U, tap('adm:settings')); check(r[0].includes('باكدج واتساب'), 'packs on, whatever v22 had saved');
r = await step('turn packs off', U, vote('🔊 ابعتها', U)); reset(); r = await step('open ⚽', U, tap('pk:5:0'), 1200); check(!stats.inPacks.length && stats.alone.length === 3, 'one by one');
await step('settings', U, tap('adm:settings')); await step('turn packs on', U, vote('📦 ابعتها', U)); reset(); await step('open ⚽', U, tap('pk:5:0'), 900); check(stats.inPacks.length === 3, 'packs are back');
await step('/stickerpack off', U, say('/stickerpack off')); check(gallery().settings.packs === false, 'off'); await step('/stickerpack on', U, say('/stickerpack on')); check(gallery().settings.packs === true, 'on'); r = await step('help', U, say('/help')); check(r[0].includes('/packtest'), 'help');
finish();
