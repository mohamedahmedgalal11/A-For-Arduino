// v31: long sounds come alone, no ID anywhere, delete/rename by sending the sticker, whole packs are added,
// a video without sound + a voice, «ستيكراتي» sends the stickers, the admin gets every new sticker
import * as h from './h.mjs'; import { phonePack } from './phone.mjs';
import { existsSync, readFileSync, readdirSync } from 'node:fs'; const { labelSticker } = await import('./soundsticker.js'); // after the mock of Baileys
const { U, W, X, Y, check, finish, gallery, log, reset, say, stats, step, tap, video, vote, voice, silentSticker, soundSticker, ogg1, ogg2, variant, anim } = h;
const S = process.env.S; const alone = () => stats.alone.slice().sort((a, b) => a - b).join();
const file = (n, ext) => readFileSync(`data/stickers/${gallery().stickers[n - 1].id}.${ext}`);
const ours = (n) => labelSticker(file(n, 'webp'), null, { name: 'Meedo GelGel Sound Sticker', publisher: 'x', key: gallery().stickers[n - 1].id });
const V = `${S}/video/out`; const theirs = ['bikes_portrait_5', 'bunny_portrait_5', 'bikes_land_10', 'bunny_square_5'].map((f) => ({ webp: readFileSync(`${V}/${f}.webp`), ogg: readFileSync(`${V}/${f}.ogg`) }));
const from = log.length;
await new Promise((r) => setTimeout(r, 4000));
await step('the admin says hello (so the bot knows the chat)', U, say('اهلا'));
// 🔥 = 12, 13 + 14 (40 seconds)
reset(); let r = await step('open 🔥', W, tap('pk:6:0'), 1500); check(stats.inPacks.sort().join() === '12,13' && alone() === '14', 'two in the pack, the long one alone with its whole sound'); check(r.some((t) => t.startsWith('👇 ودول لوحدهم بصوتهم كله')), 'says why under the pack');
reset(); r = await step('all sections', W, tap('pk:all:0'), 4000); check(stats.inPacks.length === 10 && alone() === '9,14', `all sections: 10 in packs, 9 and 14 alone (${alone()})`);
reset(); r = await step('a sticker comes back silent', W, silentSticker(ours(3)), 800); check(alone() === '3' && r.some((t) => t === '👆 ده الستيكر بصوته 🔊'), 'back alone with its sound, no number');
reset(); r = await step('a sticker comes back with its sound', W, soundSticker(ours(12), file(12, 'ogg')), 800); check(alone() === '12', 'already there: back with its sound');
await step('open 😂', W, tap('pk:2:0')); await step('all', W, vote('⭐ الكل', W), 1200); reset(); r = await step('«7» under the pack', W, say('7'), 800); check(!stats.alone.length, 'a typed number is not a sticker any more');
reset(); r = await step('«ID 2»', W, say('ID 2'), 800); check(!stats.alone.length && r.at(-1).startsWith('📊 أهلاً'), 'no IDs: the usual menu');
// a whole pack from someone: 4 new with sound, 1 without, 1 already in the gallery, 1 twice
const n0 = gallery().stickers.length;
r = await step('X sends a pack', X, phonePack(h, { name: 'Their pack', stickers: [...theirs, { webp: theirs[0].webp }, { webp: ours(3), ogg: file(3, 'ogg') }, theirs[1]] }).message, 4000);
check(r.some((t) => t.includes('*4* ستيكر بصوت') && t.includes('1 من غير صوت') && t.includes('1 موجودين')), 'says what will be added'); check(r.some((t) => t.includes('الـ 4 ستيكر دول يتنشروا في أنهي باكج')), 'one question for the section');
reset(); r = await step('chooses 🔥', X, tap('go:6'), 5000); check(gallery().stickers.length === n0 + 4, 'the 4 are added');
check(stats.inPacks.length === 8, `back to him in a pack, and to the admin (${stats.inPacks.length})`); check(r.some((t) => t.startsWith('🆕 *')) && r.some((t) => t.includes('👤')), 'the admin is told who added them');
reset(); r = await step('ستيكراتي', X, say('ستيكراتي'), 4000); check(stats.inPacks.length === 4 && r.some((t) => t.includes('ستيكراتك')), 'his stickers, in a pack');
reset(); r = await step('ستيكراتي for someone with none', Y, say('ستيكراتي'), 800); check(r[0].includes('لسه ما عملتش'), 'none yet');
// a video without sound, then a voice
for (const [what, path] of [['no sound track', `${S}/t24/noaudio.mp4`], ['a sound track that is silence', `${S}/t24/unit/out/mute.mp4`]]) {
  const n1 = gallery().stickers.length;
  r = await step(`video: ${what}`, Y, video(path), 4000); check(r.some((t) => t.includes('الفيديو ده من غير صوت')), 'asks for a voice');
  r = await step('voice', Y, voice(ogg1), 3000); r = await step('تمام', Y, say('تمام'), 1500); reset(); r = await step('go', Y, tap('go:2'), 4000);
  const s = gallery().stickers.at(-1); check(gallery().stickers.length === n1 + 1 && s.animated !== false && s.soundSha, 'a moving sticker with the voice'); check(stats.alone.length === 2, 'to him and to the admin');
}
reset(); r = await step('a video with sound still works', Y, video(`${S}/t24/unit/out/ok.mp4`), 4000); check(r.some((t) => t.includes('رقم 1')), 'numbered as before'); await step('cancel', Y, tap('cancel'));
// admin: delete by sending the sticker
r = await step('delete?', U, tap('adm:delq:all'), 800); check(r.some((t) => t.includes('ابعتلي الستيكر اللي عايز تمسحه')), 'asks for the sticker');
r = await step('an unknown sticker', U, silentSticker(variant(anim, 5)), 800); check(r.some((t) => t.includes('مش في المعرض')), 'not ours: still waiting');
const n2 = gallery().stickers.length; const gone = gallery().stickers[2].id;
r = await step('sends 3', U, silentSticker(ours(3)), 1000); check(r.some((t) => t.includes('تمسح الستيكر ده')) && !r.some((t) => t.includes('🆔')), 'asks first, no number');
r = await step('yes', U, vote('✅ أيوه', U), 1000); check(gallery().stickers.length === n2 - 1 && !gallery().stickers.some((s) => s.id === gone), 'deleted');
check(readdirSync('data/deleted').some((f) => f.startsWith(`${gone}-`) && f.endsWith('.webp')), 'its files are kept in data/deleted');
r = await step('sends a silent old one to delete', U, tap('adm:delq:all'), 600); r = await step('10 (no sound)', U, silentSticker(ours(9)), 1000); check(r.some((t) => t.includes('تمسح الستيكر ده')), 'the admin can delete the silent ones too'); await step('no', U, vote('❌', U));
r = await step('a user', W, say('امسح'), 600); check(r[0].includes('ما ينفعش'), 'cannot delete');
// rename and new sound by sending the sticker
await step('/stickerrename', U, say('/stickerrename قطة'), 600); r = await step('sends 1', U, silentSticker(ours(1)), 1000); check(gallery().stickers[0].name === 'قطة' && r.some((t) => t.includes('«قطة»')), 'renamed');
const was = gallery().stickers[1].soundSha; await step('/soundrename', U, say('/soundrename'), 600); r = await step('sends 2', U, silentSticker(ours(2)), 1000); check(r.some((t) => t.includes('الفويس أو الصوت الجديد')), 'asks for the sound');
r = await step('voice', U, voice(ogg2), 2000); check(gallery().stickers[1].soundSha !== was && r.some((t) => t.includes('صوت الستيكر اتغيّر')), 'new sound');
// nothing the bot wrote has an ID
const said = log.slice(from).map((x) => x[1]).filter((t) => typeof t === 'string' && !t.includes('PACK[') && !/^[✅❌]/.test(t));
const bad = said.filter((t) => /🆔|\bID\b|الـ ID|اي دي/.test(t)); check(!bad.length, `no ID in any message (${bad.slice(0, 3).join(' | ')})`);
finish();
