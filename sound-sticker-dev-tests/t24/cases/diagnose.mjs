// the test pack does not open: find out where the problem is, with a real pack
import * as h from './h.mjs'; import { originals, phonePack } from './phone.mjs';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
const { U, W, check, expect, finish, gallery, net, options, reset, say, sent, stats, step, tap, vote, soundSticker, silentSticker } = h; net.originals = originals;
const set = () => gallery().settings; const packs = (r) => r.filter((t) => t.includes('PACK[')); const V = `${process.env.S}/video/out`;
const theirs = ['bikes_portrait_5', 'bunny_portrait_5', 'bikes_land_10', 'bunny_square_5'].map((f) => ({ webp: readFileSync(`${V}/${f}.webp`), ogg: readFileSync(`${V}/${f}.ogg`) }));
let r = await step('/packtest', U, say('/packtest'), 900); r = await step('❌', U, vote('❌ ما فتحش', U), 900); check(set().packs === false && r[0].includes('ابعتلي هنا باكدج'), 'asks for a pack that works');
r = await step('sends one without sound', U, phonePack(h, { stickers: theirs.map(({ webp }) => ({ webp })), wrap: 0 }).message, 900); check(r[0].includes('0 منهم بصوت') && set().packTest.step === 'send', 'read, still waiting');
r = await step('sends one made by the bot', U, phonePack(h, { name: 'Meedo GelGel Sound Sticker • x', stickers: theirs }).message, 900); check(set().packTest.step === 'send', 'the bot\'s own pack is not taken as a model');
const real = phonePack(h, { stickers: theirs }); r = await step('sends a real one', U, real.message, 1200);
check(r[0].includes('4 ستيكر، 4 منهم بصوت') && r[1].includes('بنفس الطريقة') && r[2].startsWith('🧩'), 'read, same as ours'); console.log('details:', r[2].length, 'letters');
check(r.some((t) => t.includes('REAL PACK[142]')) && set().packTest.step === 'real' && options().length === 3, 'the same pack goes back, not one byte changed');
r = await step('a sticker of it arrives with sound', U, soundSticker(theirs[1].webp, theirs[1].ogg), 1500); net.foreign = false;
check(set().packTest.real === 'ok' && set().packTest.step === 'copy' && packs(r).length === 1 && packs(r)[0].includes('4 animated, 4 with sound'), 'then the same stickers in a pack the bot makes'); stats.problems = stats.problems.filter((p) => !/ID NaN|sound link|label source|sound info|shares its|repeated|ID \d+ is not/.test(p));
{ const d = `_packs/${stats.packs}`; const f = readdirSync(d).map((x) => readFileSync(`${d}/${x}`)); check(theirs.every((t) => f.some((x) => x.toString('latin1', 8, 12) === 'WEBP' && h.picOf(x) === h.picOf(t.webp)) && f.some((x) => x.equals(t.ogg))), 'their pictures and sounds, untouched'); }
net.otherSound = true; r = await step('✅ copy works', U, vote('✅ فتح', U), 1500); net.otherSound = false; check(set().packTest.step === 'pics' && packs(r)[0].includes('3 animated, 3 with sound'), 'then our pictures with their sounds');
r = await step('❌ our pictures do not', U, vote('❌ ما فتحش', U), 900); check(r[0].startsWith('🧪 نتيجة') && r[0].includes('basic: shut، real: ok، copy: ok، pics: shut') && r[0].includes('نسخة 31') && r[1].includes('واحد واحد'), 'report'); console.log(r[0]);
check(set().packs === false && set().packTest.step === undefined, 'one by one until it is fixed'); reset(); await step('a user opens 😂', W, tap('pk:2:0'), 900); check(stats.alone.length === 4 && !stats.inPacks.length, 'one by one');
await step('/stickerpack on', U, say('/stickerpack on')); reset(); r = await step('open 😂', U, tap('pk:2:0'), 900); check(stats.inPacks.length === 4 && options().some((o) => o.startsWith('🧪')), 'packs on again by hand, the test is still offered');
// next time the saved pack is used at once; the real one no longer works either
await step('/packtest', U, say('/packtest'), 900); r = await step('❌', U, vote('❌ ما فتحش', U), 900); check(r.some((t) => t.includes('REAL PACK[142]')), 'uses the saved one'); r = await step('🔇 real', U, vote('🔇 فتح', U), 900); check(r[0].includes('basic: shut، real: silent') && !r.some((t) => t.includes('PACK[')), 'the way the bot sends is the problem: stops here');
// WhatsApp removed the file of the real pack from its servers
net.gone = real.zip; await step('/packtest', U, say('/packtest'), 900); r = await step('❌', U, vote('❌ ما فتحش', U), 1500); check(!r.some((t) => t.includes('REAL PACK')) && set().packTest.step === 'copy' && packs(r).length === 1, 'goes straight to the copy'); stats.problems = stats.problems.filter((p) => !/ID NaN|sound link|label source|sound info|shares its|repeated|ID \d+ is not/.test(p)); net.gone = null;
r = await step('❌ copy', U, vote('❌ ما فتحش', U), 900); check(r[0].includes('basic: shut، copy: shut'), 'the way the bot builds is the problem');
// not a pack at all / cannot be downloaded / a user sends one
const bad = phonePack(h, { stickers: theirs }); net.gone = bad.zip; r = await step('cannot be downloaded', U, bad.message, 900); check(r.length === 1 && r[0].includes('ما قدرتش أقرا'), 'says so'); net.gone = null;
const files = readdirSync('data/debug').length; r = await step('a user sends a pack', W, phonePack(h, { stickers: theirs }).message, 3000); check(readdirSync('data/debug').length === files && r[0].includes('وصلتني الباكدج: *4*'), 'v31: its stickers are added like single ones, nothing saved for debugging');
r = await step('another way of naming the sounds', U, phonePack(h, { stickers: theirs, compress: false, soundFile: (o) => `x${o.length}.ogg` }).message, 3000); check(readdirSync('data/debug').length === files + 2 && r[0].includes('وصلتني الباكدج'), 'v31: outside /packtest the admin adds it too (the details are saved in data/debug)');
finish();
