// only sounds that can really be heard get in
import { U, W, check, finish, gallery, img, ogg1, ogg2, options, reset, say, soundSticker, silentSticker, anim, variant, voice, video, stats, step, tap, vote, log, net } from './h.mjs';
import { readFileSync } from 'node:fs';
const S = process.env.S; const D = `${S}/t24/unit/out`; const n = () => gallery().stickers.length; const quiet = net.quiet; const NO = 'مفيش أي صوت بيتسمع';
await new Promise((r) => setTimeout(r, 4000)); const start = n();
const MUTE = 'الفيديو ده من غير صوت'; const own = async (label, m) => { const a = await step(label, W, m, 3000); return a.some((t) => t.includes('أعمل بيه إيه')) ? step('the video itself', W, vote('🎬', W), 1500) : a; };
let r = await step('video with a silent track', W, video(`${D}/mute.mp4`), 3000); check(r.length === 1 && r[0].includes(MUTE), 'v31: not refused, it waits for a voice');
r = await step('a silent voice for it', W, voice(quiet), 900); check(r[0].includes(NO), 'the voice is refused, the video keeps waiting');
r = await own('a good video after it', video(`${D}/ok.mp4`)); check(r[0].includes('*رقم 1* ✅'), 'taken, and it is number 1');
r = await step('only the silent start of a video', W, video(`${D}/late.mp4`, '0:00-0:02'), 3000); check(r[0].includes(MUTE), 'the chosen part is silent: it waits for a voice');
r = await own('the part with the sound', video(`${D}/late.mp4`, '0:03-0:05')); check(r[0].includes('*رقم 2* ✅'), 'taken');
r = await own('left and right are opposites', video(`${D}/anti.mp4`)); check(r[0].includes('*رقم 3* ✅'), 'can be heard, so it is taken');
await step('تمام', W, say('تمام'), 900); for (let i = 0; i < 3; i++) r = await step('section', W, vote('😂', W), i === 2 ? 4000 : 500); check(n() === start + 3 && stats.inPacks.length + stats.alone.length === 3, 'the three good ones are in the gallery and were sent back with sound (v31: in a pack)');
r = await step('a sticker whose sound is silence', W, soundSticker(variant(anim, 1), quiet, { seconds: 4 }), 1500); check(r.some((t) => t.includes(NO)) && !r.some((t) => t.includes('رقم')), 'refused');
r = await step('a sticker without sound', W, silentSticker(variant(anim, 2)), 900); check(r.some((t) => t.includes('من غير صوت، فمش هيتضاف')), 'refused');
r = await step('a good sound sticker', W, soundSticker(variant(anim, 3), ogg1), 1500); check(r.some((t) => t.includes('✅')), 'taken'); await step('تمام', W, say('تمام'), 900); await step('section', W, vote('😂', W), 2500); check(n() === start + 4, 'added');
await step('photo', W, img(), 700); r = await step('silent voice', W, voice(quiet), 900); check(r[0].includes(NO), 'refused, the photo keeps waiting'); r = await step('silent video for its sound', W, video(`${D}/mute.mp4`, 'صوت'), 900); check(r[0].includes(NO), 'refused too');
r = await step('good voice', W, voice(ogg2), 1500); check(r[0].includes('✅'), 'now it is a sticker'); await step('تمام', W, say('تمام'), 900); await step('section', W, vote('😂', W), 2500); check(n() === start + 5, 'added');
// the old one in the gallery whose file is silence (sticker 2)
r = await step('panel', U, tap('adm')); check(r[0].includes('🔇 من غير صوت: 1 ستيكر'), 'found when the bot started'); reset(); await step('user opens 🐱', W, tap('pk:4:0'), 900); check(stats.inPacks.join() === '3,1' && !stats.alone.length, 'not sent to people');
reset(); r = await step('admin opens 🐱', U, tap('pk:4:0'), 900); check([...stats.inPacks, ...stats.alone].sort().join() === '1,2,3', 'the admin sees all three'); check(readFileSync('data/stickers/2.ogg').equals(quiet), 'its file was not touched');
await step('/soundrename', U, say('/soundrename')); await step('sends 2', U, silentSticker(readFileSync('data/stickers/2.webp')), 900); r = await step('with silence', U, voice(quiet), 900); check(r[0].includes(NO) && readFileSync('data/stickers/2.ogg').equals(quiet), 'refused');
await step('/soundrename', U, say('/soundrename')); await step('sends 2', U, silentSticker(readFileSync('data/stickers/2.webp')), 900); r = await step('with a real sound', U, voice(variant(ogg2, 5)), 900); check(r.some((t) => t.includes('اتغيّر')), 'changed'); reset(); await step('user opens 🐱', W, tap('pk:4:0'), 900); check(stats.inPacks.length === 3 && !stats.alone.length, 'now people get it too'); r = await step('panel', U, tap('adm')); check(!r[0].includes('🔇'), 'no longer in the list');
finish();
