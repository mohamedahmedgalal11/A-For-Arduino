// The helpers of v24 on real sounds and pictures, checked with ffmpeg / sharp
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const R = process.env.R || new URL('../../../whatsapp-sound-sticker-bot', import.meta.url).pathname;
const S = process.env.S;
const m = await import(`${R}/soundsticker.js`);
const k = await import(`${R}/stickerpack.js`);
const sharp = createRequire(`${R}/x.js`)('sharp');
const dir = `${S}/t24/unit/out`; mkdirSync(dir, { recursive: true });
const ff = (...a) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...a]);
const sha = (b) => createHash('sha256').update(b).digest('hex');
let bad = 0;
const check = (name, ok, more = '') => { if (!ok) bad++; console.log(`${ok ? '✔' : '✘ FAIL'} ${name} ${more}`); };
const pcm = (f) => { const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'warning', '-i', f, '-f', 's16le', '-'], { maxBuffer: 1 << 28 }); return { data: r.stdout, err: r.stderr.toString() }; };

// ---- sounds
ff('-f', 'lavfi', '-i', 'sine=440:duration=50,volume=0.5', '-ac', '1', '-c:a', 'libopus', '-b:a', '48k', `${dir}/long.ogg`);
ff('-f', 'lavfi', '-i', 'sine=440:duration=12', '-ac', '1', '-c:a', 'libopus', '-b:a', '48k', `${dir}/short.ogg`);
ff('-f', 'lavfi', '-i', 'sine=440:duration=40', '-ac', '1', '-c:a', 'libopus', '-b:a', '48k', '-page_duration', '5000000', `${dir}/bigpages.ogg`);
const long = readFileSync(`${dir}/long.ogg`), short = readFileSync(`${dir}/short.ogg`), big = readFileSync(`${dir}/bigpages.ogg`);
for (const [n, src] of [['long', long], ['bigpages', big]]) {
  const cut = m.cutOgg(src, 29.5);
  writeFileSync(`${dir}/${n}-cut.ogg`, cut);
  const a = pcm(`${dir}/${n}.ogg`), b = pcm(`${dir}/${n}-cut.ogg`);
  const sec = b.data.length / 2 / 48000;
  check(`${n}: cut`, sec <= 29.5 && sec > 24, `${sec.toFixed(2)}s, oggInfo ${m.oggInfo(cut).seconds.toFixed(2)}s`);
  check(`${n}: decodes without warnings`, !b.err, b.err.slice(0, 200));
  check(`${n}: same samples as the start of the original`, a.data.subarray(0, b.data.length).equals(b.data));
}
check('short sound is left alone', m.cutOgg(short, 29.5) === short);
const copy = m.copyOgg(short); writeFileSync(`${dir}/copy.ogg`, copy);
const c1 = pcm(`${dir}/short.ogg`), c2 = pcm(`${dir}/copy.ogg`);
check('copy: other file, same sound', sha(copy) !== sha(short) && c1.data.equals(c2.data) && !c2.err && copy.length === short.length, c2.err);
// a real sealed page must come out the same when sealed again
const again = m.cutOgg(m.copyOgg(long), 29.5); writeFileSync(`${dir}/again.ogg`, again);
check('cut of a copy decodes', !pcm(`${dir}/again.ogg`).err);

// ---- silence
ff('-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', '5', '-c:a', 'libopus', `${dir}/silent.ogg`);
ff('-f', 'lavfi', '-i', 'anoisesrc=d=5:a=0.0008', '-c:a', 'libopus', `${dir}/hiss.ogg`);
ff('-f', 'lavfi', '-i', 'sine=440:duration=5,volume=0.1', '-c:a', 'libopus', `${dir}/quiet.ogg`);
ff('-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono:d=9', '-f', 'lavfi', '-i', 'sine=300:duration=1', '-filter_complex', '[0][1]concat=n=2:v=0:a=1', '-c:a', 'libopus', `${dir}/end.ogg`);
check('silent', await m.isSilent(`${dir}/silent.ogg`));
check('hiss at -62 dB counts as silent', await m.isSilent(`${dir}/hiss.ogg`));
check('quiet but audible', !(await m.isSilent(`${dir}/quiet.ogg`)));
check('sound only at the end', !(await m.isSilent(`${dir}/end.ogg`)));
check('part of it silent', await m.isSilent(`${dir}/end.ogg`, { start: 0, duration: 5 }));
check('part of it audible', !(await m.isSilent(`${dir}/end.ogg`, { start: 8, duration: 5 })));

// ---- videos: silent track, left and right opposites
const V = (out, ...audio) => ff('-f', 'lavfi', '-i', 'testsrc=s=320x240:r=15:d=3', ...audio, '-t', '3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', out);
V(`${dir}/mute.mp4`, '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo');
V(`${dir}/anti.mp4`, '-f', 'lavfi', '-i', 'sine=440:duration=3', '-af', 'pan=stereo|c0=c0|c1=-1*c0');
V(`${dir}/ok.mp4`, '-f', 'lavfi', '-i', 'sine=440:duration=3');
const build = (f) => m.buildSoundSticker(`${dir}/${f}`, { duration: 60, outBase: `${dir}/${f}`, packName: 'x', publisher: 'y' }).then((r) => r, (e) => e);
check('video with a silent track is refused', (await build('mute.mp4')).code === 'SILENT');
const anti = await build('anti.mp4');
check('left and right opposite: one side is used', anti.seconds === 3 && !(await m.isSilent(`${dir}/anti.mp4.ogg`)), anti.message || '');
const ok = await build('ok.mp4');
check('normal video', ok.seconds === 3 && Buffer.from(ok.waveform, 'base64').length === 64, ok.message || '');
check('silent voice', (await m.importSound(readFileSync(`${dir}/silent.ogg`), `${dir}/v.ogg`, { mimetype: 'audio/ogg; codecs=opus', seconds: 5 }).then(() => ({}), (e) => e)).code === 'SILENT');

// ---- pictures
const rgba = async (webp) => { const { data, info } = await sharp(webp, { animated: true }).ensureAlpha().raw().toBuffer({ resolveWithObject: true }); return { data, info }; };
const still = readFileSync(`${S}/assets/still.webp`), anim = readFileSync(`${S}/assets/anim.webp`);
check('normal animated sticker is left as is', k.fitPack({ webp: readFileSync(`${S}/video/out/bikes_land_10.webp`) }).webp.equals(readFileSync(`${S}/video/out/bikes_land_10.webp`)));
const small = await sharp({ create: { width: 200, height: 300, channels: 4, background: '#ff0000ff' } }).webp({ lossless: true }).toBuffer();
const mid = m.centred(small, 512); writeFileSync(`${dir}/mid.webp`, mid);
{
  const { data, info } = await rgba(mid); const w = m.webpInfo(mid);
  const px = (x, y) => [...data.subarray((y * info.width + x) * 4, (y * info.width + x) * 4 + 4)].join();
  check('small picture is centred in 512', w.width === 512 && w.height === 512 && w.animated && w.frames === 2 && px(256, 256) === '255,0,0,255' && px(5, 5).endsWith(',0') && px(155, 105) !== px(170, 110), `${JSON.stringify(w)} ${px(256, 256)} ${px(5, 5)} ${px(158, 256)} ${px(154, 256)}`);
  check('centred: the same picture for the bot', m.pictureId(mid) === m.pictureId(small));
}
// too long and too heavy animations
const frames = await Promise.all(Array.from({ length: 24 }, (_, i) => sharp({ create: { width: 512, height: 512, channels: 4, background: { r: i * 10, g: 100, b: 200, alpha: 1 } } }).png().toBuffer()));
const slow = await sharp(frames, { join: { animated: true } }).webp({ delay: Array(24).fill(1000), lossless: true, minSize: true }).toBuffer();
const fit = k.fitPack({ webp: slow }).webp; const fw = m.webpInfo(fit);
check('24 s animation is shortened to 10 s', fw.ms <= 10000 && fw.frames > 1 && !k.packProblem({ webp: fit }), JSON.stringify(fw)); await rgba(fit);
const noise = () => sharp({ create: { width: 512, height: 512, channels: 3, background: '#000', noise: { type: 'gaussian', mean: 128, sigma: 60 } } }).png().toBuffer();
const heavy = await sharp(await Promise.all(Array.from({ length: 12 }, noise)), { join: { animated: true } }).webp({ delay: Array(12).fill(300), quality: 60, effort: 0 }).toBuffer();
const hf = k.fitPack({ webp: heavy }).webp; const hw = m.webpInfo(hf);
check('heavy animation gets under 500 KB', heavy.length > 512000 ? !k.packProblem({ webp: m.labelSticker(hf, short, { name: 'x'.repeat(100), publisher: 'ID 999 · ' + 'س'.repeat(60), source: 'x'.repeat(44) }) }) : false, `${heavy.length >> 10}K -> ${hf.length >> 10}K ${JSON.stringify(hw)}`); await rgba(hf);
const bigStill = await sharp(await noise()).webp({ quality: 45 }).toBuffer();
const bs = k.fitPack({ webp: bigStill }).webp;
check('heavy photo becomes an animated one', bigStill.length > 101376 ? m.webpInfo(bs).animated && !k.packProblem({ webp: bs }) : false, `${bigStill.length >> 10}K -> ${bs.length >> 10}K`);
const wave = Buffer.from(Array.from({ length: 64 }, (_, i) => i));
const f2 = k.fitPack({ webp: anim, ogg: long, waveform: wave }); const w2 = f2.waveform;
check('v31: a long sound is not cut (it goes alone)', f2.ogg === long && w2.equals(wave) && k.packProblem(f2) === 'long', [...w2].slice(-3).join());
check('waveform of a short sound is the same', Buffer.from(k.fitPack({ webp: anim, ogg: short, waveform: wave }).waveform).equals(wave));
check('broken label reads as null', m.readExif(m.addExif(still, {})) !== null && m.readExif(small) === null);
console.log(bad ? `✘ ${bad} FAILED` : '✅ all good');
