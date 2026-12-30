// 1 the phone opens everything · 2 photos do not work · 3 answers by tapping stickers · 4 opens without sound · also: results saved by v23
import { U, W, check, expect, finish, gallery, net, options, reset, say, silentSticker, soundSticker, stats, step, tap, vote } from './h.mjs';
import { readFileSync, readdirSync } from 'node:fs';
// 😂(2): 6 normal, 2 with 35 seconds, 2 photos, 1 old silent = 11
const ALL = Array.from({ length: 11 }, (_, i) => i + 1); const SOUND = ALL.filter((n) => gallery().stickers[n - 1].sound !== false); const set = () => gallery().settings; const packs = (r) => r.filter((t) => t.includes('PACK['));
check(set().packTest.extras === 'shut', 'v23 was tested here before, its answers are still in the settings');
reset(); let r = await step('open 😂 before any new test', W, tap('pn:2:0:11'), 1200); check(packs(r).length === 1 && stats.alone.sort((a, b) => a - b).join() === '4,10', 'the old answer no longer keeps photos out; v31: the two long sounds come alone'); expect('😂', SOUND, [...stats.inPacks, ...stats.alone]);
r = await step('/packtest', U, say('/packtest'), 900);
check(r[0].startsWith('🧪') && packs(r).length === 1 && packs(r)[0].includes(' 3 animated, 3 with sound') && options().length === 3, 'one small pack of 3 and one question');
r = await step('✅', U, vote('✅ فتح', U), 1200); check(set().packs === true && set().packTest.basic === 'ok' && packs(r).length === 1 && packs(r)[0].includes(' 3 animated, 3 with sound') && r.at(-1).includes('صور ثابتة'), 'second pack: 2 photos + 1 moving');
r = await step('✅ again', U, vote('✅ فتح', U), 900); check(JSON.stringify(set().packTest) === '{"basic":"ok","photos":"ok"}' && r.at(-1).includes('تمام'), 'done');
reset(); r = await step('open 😂', U, tap('pk:2:0'), 1200); check(packs(r).length === 1 && stats.inPacks.length === 8 && stats.alone.length === 3 && !options().some((o) => o.startsWith('🧪')), 'everything with sound is in the pack, and the test is no longer offered'); expect('😂', ALL, [...stats.inPacks, ...stats.alone]);
// photos do not work in the phone
await step('/packtest', U, say('/packtest'), 900); r = await step('✅', U, vote('✅ فتح', U), 1200); r = await step('❌ for the photos', U, vote('❌ ما فتحش', U), 900);
check(JSON.stringify(set().packTest) === '{"basic":"ok","photos":"shut"}' && set().packs === true && r.at(-1).includes('تمام'), 'packs stay on');
reset(); r = await step('open 😂', U, tap('pk:2:0'), 1200); check(packs(r).length === 2 && packs(r)[0].includes('6 animated') && packs(r)[1].includes('3 still') && stats.inPacks.length === 8 && stats.alone.length === 3, 'the 2 photos in a pack of their own'); expect('😂', ALL, [...stats.inPacks, ...stats.alone]);
// a sticker of the test pack is tapped and lands in the chat: that is the answer
const inside = (n) => { const d = `_packs/${n}`; const f = readdirSync(d); const w = f.find((x) => x.endsWith('.webp')); const id = numOf(readFileSync(`${d}/${w}`)); return [readFileSync(`${d}/${w}`), readFileSync(`data/stickers/${gallery().stickers[id - 1].id}.ogg`)]; };
await step('/packtest', U, say('/packtest'), 900); r = await step('its sticker arrives with sound', U, soundSticker(...inside(stats.packs)), 1200); check(r[0].includes('بصوته') && set().packTest.basic === 'ok' && packs(r).length === 1, 'counted as ✅, goes on by itself');
r = await step('pressing ✅ of the first question too', U, tap('adm:pt:basic:ok'), 700); check(!r.length, 'an answer to an old question does nothing');
r = await step('sticker of the second pack arrives silent', U, silentSticker(inside(stats.packs)[0]), 900); check(r[0].includes('من غير صوت') && set().packTest.photos === 'silent' && r.at(-1).includes('تمام'), 'counted as 🔇');
r = await step('the same sticker again, no test is running', U, soundSticker(...inside(stats.packs)), 900); check(r.some((t) => t.includes('SOUND_STICKER')) && r.some((t) => t.includes('بصوته')), 'sent back with its sound');
const n = gallery().stickers.length; check(n === 11, 'nothing was added to the gallery');
await step('/packtest', U, say('/packtest'), 900); r = await step('twice', U, say('/packtest'), 900); check(options().length === 3, 'can start again'); r = await step('silent', U, vote('🔇 فتح', U), 900);
check(set().packs === false && set().packTest.step === 'send' && r[0].includes('ابعتلي هنا باكدج'), 'opens without sound: asks for a pack that works, gallery goes back to one by one');
reset(); r = await step('open 😂 meanwhile', W, tap('pn:2:0:11'), 1500); check(!packs(r).length, 'no packs meanwhile'); expect('one by one', SOUND, stats.alone);
finish();
