import { U, W, X, check, expect, finish, gallery, net, options, reset, say, send, stats, step, tap, vote, silentSticker } from './h.mjs';
const packs = (r) => r.filter((t) => t.includes('PACK['));
net.failPack = true; reset(); let r = await step('pack upload fails', W, tap('pk:2:0'), 1500);
expect('comes one by one instead', [1, 2, 3], stats.alone); check(r.some((t) => t.includes('الباكدج ما اتبعتش')) && !r.some((t) => t.includes('افتح الباكدج') || t.includes('من غير صوت')), 'tells, and no pack text');
reset(); r = await step('admin, fails too', U, tap('pk:2:0'), 1500); expect('admin one by one with info', [1, 2, 3], stats.alone); check(r.filter((t) => /^👆 [^\n]+\n👤/.test(t)).length === 3, 'info under each');
r = await step('/packtest fails too', U, say('/packtest'), 900); check(r.some((t) => t.startsWith('❌ ')) && gallery().settings.packTest === undefined, 'the error is shown, no question about a pack that never went');
net.failPack = false; reset(); await step('works again', W, tap('pk:2:0'), 900); check(stats.inPacks.length === 3, 'failure was not remembered');
net.failThumb = true; reset(); r = await step('only the small picture fails', X, tap('pk:3:0'), 900); check(stats.inPacks.length === 3 && r.some((t) => t.includes('thumb no')), 'the pack still goes'); net.failThumb = false;
// sending one sticker back with its sound fails (v31: by sending the sticker, not its ID)
const { labelSticker } = await import('./soundsticker.js'); const { readFileSync } = await import('node:fs');
const st2 = gallery().stickers[1]; const back2 = () => silentSticker(labelSticker(readFileSync(`data/stickers/${st2.id}.webp`), null, { name: 'x', publisher: 'x', key: st2.id }));
net.failAll = true; const s = back2(); reset(); r = await step('no internet at all', W, s, 2000); net.failAll = false; check(!stats.alone.length, 'nothing goes'); reset(); r = await step('asks again', W, back2(), 700); check(stats.alone.join() === '2', 'works when the line is back');
// files with problems: one webp missing, one ogg missing, one file that is not a WebP
reset(); r = await step('damaged files', W, tap('pn:4:0:6'), 1200); check(stats.inPacks.length === 4, 'the good ones still come in a pack'); console.log('alone', stats.alone);
reset(); r = await step('a picture that cannot be read, between good ones', W, tap('pk:6:0'), 1200); check(stats.inPacks.length === 3 && r.at(-1).startsWith('📊'), 'the good ones still come in a pack'); console.log('alone', stats.alone);
reset(); r = await step('sound of 1.1MB', W, tap('pk:7:0'), 1200); check(stats.inPacks.length === 4 && stats.alone.join() === '21', 'only the one no pack can hold comes alone, nothing is lost'); check(r.some((t) => t.startsWith('👇 ودول لوحدهم')), 'and says why');
reset(); r = await step('one good + one impossible', W, tap('pk:9:0'), 1200); check(!packs(r).length && stats.alone.length === 2, 'both come alone, no pack of one'); check(!r.some((t) => t.startsWith('👇 ودول لوحدهم')), 'no text about a pack');
r = await step('panel tells which', U, tap('adm')); check(r[0].includes('⚠️ ملفات ناقصة في 2 ستيكر'), 'missing files are named');
// two people ask for the same new pack at the same moment: uploaded once
net.delay = 300; const before = net.uploads; reset(); send(W, tap('pk:5:0')); await step('two at once', X, tap('pk:5:0'), 2500); check(stats.inPacks.length === 6 && net.uploads - before === 2, `uploaded once (${net.uploads - before})`);
finish();
